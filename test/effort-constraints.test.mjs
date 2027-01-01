import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import {
  filterEffortOptionsForModel,
  mergeLearnedEffortConstraint,
  parseEffortValidationError,
  readClaudeCapabilityHints,
  resolveEffectiveModelKey,
} from '../dist/conversation/effort-constraints.js';
import { lostSession } from '../dist/conversation-context.js';

const shortTemp = process.platform === 'win32' ? tmpdir() : '/tmp';

const WESTLAKE_400 = [
  'Internal error: API Error: 400 WestlakeHPC: 1 validation error:',
  `  {'type': 'literal_error', 'loc': '***.***.effort', 'msg': "Input should be 'none', 'minimal', 'low', 'medium', 'high' or 'xhigh'", 'input': 'max', 'ctx': {'expected': "'none', 'minimal', 'low', 'medium', 'high' or 'xhigh'"}} (HTTP 400)`,
].join('\n');

const ALL_CLAUDE_EFFORTS = [
  { value: 'default', name: 'Default' },
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'Xhigh' },
  { value: 'max', name: 'Max' },
];

test('parseEffortValidationError extracts allowed enum and rejected values without false positives', () => {
  const westlake = parseEffortValidationError(WESTLAKE_400);
  assert.ok(westlake);
  assert.deepEqual(westlake.rejected, ['max']);
  assert.deepEqual(westlake.allowed, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);

  const generic = parseEffortValidationError(
    'HTTP 400: invalid reasoning_effort value "xhigh"; supported values: low, medium, high.',
  );
  assert.ok(generic);
  assert.deepEqual(generic.rejected, ['xhigh']);
  assert.deepEqual(generic.allowed, ['low', 'medium', 'high']);

  const rejectOnly = parseEffortValidationError("BadRequestError: unsupported effort level 'max'");
  assert.ok(rejectOnly);
  assert.deepEqual(rejectOnly.rejected, ['max']);
  assert.equal(rejectOnly.allowed, undefined);

  // Unrelated 400 errors must never trigger effort constraints.
  assert.equal(parseEffortValidationError('HTTP 400: Invalid model identifier'), null);
  assert.equal(parseEffortValidationError('HTTP 400: max_tokens exceeds model context window'), null);
  assert.equal(parseEffortValidationError('HTTP 429: rate limit exceeded'), null);
});

test('filterEffortOptionsForModel applies model capabilities and learned server rules per model', () => {
  const options = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      current: 'opus',
      values: [
        { value: 'opus', name: 'westlakehpc/deepseek-v4.1-flash[1m] (opus)' },
        { value: 'westlakehpc/qwen3.8-27b', name: 'Qwen3.8 27B' },
        { value: 'google/gemini-3-flash-preview', name: 'Gemini 3 Flash' },
        { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ],
    },
    {
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      current: 'xhigh',
      values: ALL_CLAUDE_EFFORTS,
    },
  ];
  const hints = readClaudeCapabilityHints(undefined, {
    HOME: '/nonexistent-rho-test-home',
    CLAUDE_CODE_EFFORT_LEVEL: 'xhigh',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'westlakehpc/deepseek-v4.1-flash[1m]',
    CLAUDE_CODE_MODEL_CAPABILITIES: [
      'westlakehpc/deepseek-v4.1-flash=effort,max_effort',
      'westlakehpc/qwen3.8-27b=effort,xhigh_effort',
      'google/gemini-3-flash-preview=effort',
      'claude-opus-5-5=effort,xhigh_effort,max_effort',
    ].join(';'),
  });

  assert.equal(resolveEffectiveModelKey(options, 'opus', hints), 'westlakehpc/deepseek-v4.1-flash');

  // DeepSeek Flash: xhigh and unsafe default (xhigh) hidden; current steps down to high.
  const deepseek = filterEffortOptionsForModel(options, { backend: 'claude-acp', chosenModel: 'opus', claudeHints: hints });
  const deepseekEff = deepseek.find(o => o.id === 'effort');
  assert.deepEqual(deepseekEff.values.map(v => v.value), ['low', 'medium', 'high', 'max']);
  assert.equal(deepseekEff.current, 'high');

  // After learning WestlakeHPC 400 (input: max, active: xhigh), both max and xhigh are hidden -> low/medium/high only.
  const learned = mergeLearnedEffortConstraint(undefined, parseEffortValidationError(WESTLAKE_400), 'xhigh', '2026-12-28T00:00:00Z');
  assert.ok(learned.rejected.includes('max'));
  assert.ok(learned.rejected.includes('xhigh'));
  const deepseekLearned = filterEffortOptionsForModel(options, {
    backend: 'claude-acp',
    chosenModel: 'opus',
    claudeHints: hints,
    learnedConstraints: { 'claude-acp::westlakehpc/deepseek-v4.1-flash': learned },
  });
  assert.deepEqual(deepseekLearned.find(o => o.id === 'effort').values.map(v => v.value), ['low', 'medium', 'high']);
  assert.equal(deepseekLearned.find(o => o.id === 'effort').current, 'high');

  // Qwen3.8 27B: supports xhigh, not max -> hides max, keeps default & xhigh.
  const qwen = filterEffortOptionsForModel(options, { backend: 'claude-acp', chosenModel: 'westlakehpc/qwen3.8-27b', claudeHints: hints });
  assert.deepEqual(qwen.find(o => o.id === 'effort').values.map(v => v.value), ['default', 'low', 'medium', 'high', 'xhigh']);
  assert.equal(qwen.find(o => o.id === 'effort').current, 'xhigh');

  // Gemini 3 Flash: supports low/medium/high only -> hides xhigh, max, and unsafe default.
  const gemini = filterEffortOptionsForModel(options, { backend: 'claude-acp', chosenModel: 'google/gemini-3-flash-preview', claudeHints: hints });
  assert.deepEqual(gemini.find(o => o.id === 'effort').values.map(v => v.value), ['low', 'medium', 'high']);
  assert.equal(gemini.find(o => o.id === 'effort').current, 'high');

  // Claude Opus 5.5: supports all levels -> untouched.
  const opus55 = filterEffortOptionsForModel(options, { backend: 'claude-acp', chosenModel: 'claude-opus-5-5', claudeHints: hints });
  assert.deepEqual(opus55.find(o => o.id === 'effort').values.map(v => v.value), ['default', 'low', 'medium', 'high', 'xhigh', 'max']);
});

const effortPeer = `import fs from 'node:fs';
import {createInterface} from 'node:readline';
const log=v=>fs.appendFileSync(process.env.RHO_ACP_TEST_LOG,JSON.stringify(v)+'\\n');
const out=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\\n');
const settings=[
  {id:'model',name:'Model',category:'model',type:'select',currentValue:'opus',options:[
    {value:'opus',name:'westlakehpc/deepseek-v4.1-flash[1m] (opus)'},
    {value:'westlakehpc/qwen3.8-27b',name:'Qwen3.8 27B'},
    {value:'google/gemini-3-flash-preview',name:'Gemini 3 Flash'},
  ]},
  {id:'effort',name:'Effort',category:'thought_level',type:'select',currentValue:'xhigh',options:[
    {value:'default',name:'Default'},
    {value:'low',name:'Low'},
    {value:'medium',name:'Medium'},
    {value:'high',name:'High'},
    {value:'xhigh',name:'Xhigh'},
    {value:'max',name:'Max'},
  ]}
];
let n=0;
createInterface({input:process.stdin}).on('line',line=>{
  const r=JSON.parse(line),p=r.params,reply=result=>out({id:r.id,result});
  if(!r.method)return;
  log({kind:r.method,configId:p?.configId,value:p?.value,effort:settings[1].currentValue,model:settings[0].currentValue});
  if(r.method==='initialize')return reply({protocolVersion:1,agentInfo:{name:'claude-acp-test',version:'1.0.0'},agentCapabilities:{loadSession:true,sessionCapabilities:{close:{},delete:{}}}});
  if(r.method==='session/new')return reply({sessionId:'s-'+(++n),configOptions:settings});
  if(r.method==='session/load')return reply({configOptions:settings});
  if(r.method==='session/set_config_option'){
    const opt=settings.find(x=>x.id===p.configId);
    if(opt)opt.currentValue=p.value;
    return reply({configOptions:settings});
  }
  if(r.method==='session/delete'||r.method==='session/close')return reply({});
  if(r.method==='session/prompt'){
    const eff=settings[1].currentValue;
    if(settings[0].currentValue==='opus'&&(eff==='xhigh'||eff==='max')){
      const err="API Error: 400 WestlakeHPC: 1 validation error:\\n  {'type': 'literal_error', 'loc': '***.***.effort', 'msg': \\"Input should be 'none', 'minimal', 'low', 'medium', 'high' or 'xhigh'\\", 'input': 'max', 'ctx': {'expected': \\"'none', 'minimal', 'low', 'medium', 'high' or 'xhigh'\\"}} (HTTP 400)";
      out({method:'session/update',params:{sessionId:p.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:err},messageId:'err'}}});
      return out({id:r.id,error:{code:-32603,message:'Internal error: '+err}});
    }
    out({method:'session/update',params:{sessionId:p.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ok effort='+eff+' model='+settings[0].currentValue},messageId:'a'}}});
    return reply({stopReason:'end_turn'});
  }
});`;

test('Rho steps down disallowed default effort, learns HTTP 400 effort constraints, and never mutates ~/.claude/settings.json', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-effort-'));
  const fakeHome = path.join(root, 'fake-home');
  const claudeDir = path.join(fakeHome, '.claude');
  await fs.mkdir(claudeDir, { recursive: true });
  await fs.mkdir(path.join(root, 'project'), { recursive: true });

  const claudeSettingsPath = path.join(claudeDir, 'settings.json');
  const originalClaudeSettings = JSON.stringify({
    model: 'westlakehpc/deepseek-v4.1-flash[1m]',
    effortLevel: 'xhigh',
    env: {
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'westlakehpc/deepseek-v4.1-flash[1m]',
      CLAUDE_CODE_MODEL_CAPABILITIES: [
        'westlakehpc/deepseek-v4.1-flash=effort,max_effort',
        'westlakehpc/qwen3.8-27b=effort,xhigh_effort',
        'google/gemini-3-flash-preview=effort',
      ].join(';'),
    },
  }, null, 2);
  await fs.writeFile(claudeSettingsPath, originalClaudeSettings, 'utf8');

  const peerFile = path.join(root, 'peer.mjs');
  const logFile = path.join(root, 'calls.jsonl');
  await fs.writeFile(peerFile, effortPeer, 'utf8');

  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.service'),
    coreBinary: path.join(root, 'absent-core'),
    rscript: 'Rscript',
    claudeAcp: {
      command: { file: process.execPath, args: [peerFile] },
      env: {
        HOME: fakeHome,
        RHO_ACP_TEST_LOG: logFile,
        CLAUDE_CODE_MODEL_CAPABILITIES: '',
        CLAUDE_CODE_EFFORT_LEVEL: '',
        ANTHROPIC_DEFAULT_OPUS_MODEL: '',
        ANTHROPIC_MODEL: '',
      },
    },
  }).start();

  const operator = new CheckedClient({ url: service.url, token: service.adminToken });
  const person = new BrowserClient({ url: service.url });
  const project = await operator.call('project.open', { path: 'project' });
  const call = (method, body = {}) => person.call(method, { projectId: project.id, ...body });
  const until = async (read, predicate) => {
    for (let i = 0; i < 200; i++) {
      const r = await read();
      if (predicate(r)) return r;
      await new Promise(r => setTimeout(r, 15));
    }
    throw new Error('Condition not reached.');
  };

  try {
    // 1. Fresh conversation starts with NO user effort config; pre-flight preferred.effort steps
    //    down xhigh -> high BEFORE Turn 1, so Turn 1 succeeds without HTTP 400!
    const started = await call('conversation.start', { changeId: 'eff-t1', text: 'hello' });
    const convId = started.conversation.conversationId;
    const turn1 = await until(() => call('conversation.read', { conversationId: convId }), r => r.turns.at(-1).state !== 'running');
    assert.equal(turn1.turns[0].state, 'completed', `Turn 1 should succeed with auto-stepdown, got: ${turn1.turns[0].problem}`);
    assert.match(turn1.turns[0].steps[0].text, /ok effort=high/);

    // UI options immediately hide xhigh and unsafe default (since settings.json effortLevel is xhigh).
    const obsEffort1 = turn1.observation.config.options.find(o => o.id === 'effort');
    assert.deepEqual(obsEffort1.values.map(v => v.value), ['low', 'medium', 'high', 'max']);
    assert.equal(obsEffort1.current, 'high');

    // Global settings also filter effort options for the default model.
    const settings1 = await until(() => call('conversation.settings.read'), s => !!s.offered['claude-acp']);
    const globalEff1 = settings1.offered['claude-acp'].options.find(o => o.id === 'effort');
    assert.deepEqual(globalEff1.values.map(v => v.value), ['low', 'medium', 'high', 'max']);

    // 2. Explicitly choose 'max' (allowed by static capabilities, rejected by WestlakeHPC server).
    //    Turn 2 hits the real WestlakeHPC 400 -> Rho learns it, narrows dropdown to low/medium/high,
    //    and auto-steps the live session + config back down to 'high'.
    await call('conversation.configure', { conversationId: convId, configId: 'effort', value: 'max' });
    // Force the same checkpoint that can fire while the local policy is
    // still being saved. The first terminal read must include the recovery.
    const chat = service.conversations, learn = chat.recordEffortConstraint;
    let duringLearning;
    chat.recordEffortConstraint = async (...args) => {
      const live = [...chat.live.values()].find(l => l.conversation.id === convId);
      await chat.serial(project.id, () => chat.write(live.project, live.conversation));
      duringLearning = (await call('conversation.read', { conversationId: convId })).turns.at(-1).state;
      return learn(...args);
    };
    await call('conversation.send', { conversationId: convId, changeId: 'eff-t2', text: 'trigger max 400' });
    const turn2 = await until(() => call('conversation.read', { conversationId: convId }), r => r.turns.length >= 2 && r.turns.at(-1).state !== 'running');
    chat.recordEffortConstraint = learn;
    assert.equal(duringLearning, 'running');
    assert.equal(turn2.turns[1].state, 'failed');
    assert.match(turn2.turns[1].problem, /^Rho hid unsupported effort values for westlakehpc\/deepseek-v4\.1-flash and switched effort to high\./);
    assert.equal(turn2.config.effort, 'high');

    // Dropdown on both the conversation and global settings now shows ONLY low/medium/high!
    const obsEffort2 = turn2.observation.config.options.find(o => o.id === 'effort');
    assert.deepEqual(obsEffort2.values.map(v => v.value), ['low', 'medium', 'high']);
    assert.equal(obsEffort2.current, 'high');

    const settings2 = await call('conversation.settings.read');
    assert.deepEqual(
      settings2.offered['claude-acp'].options.find(o => o.id === 'effort').values.map(v => v.value),
      ['low', 'medium', 'high'],
    );

    // Persisted in Rho's own agent-settings.json (never ~/.claude/settings.json).
    const rawSettingsFile = JSON.parse(await fs.readFile(path.join(root, '.service', 'agent-settings.json'), 'utf8'));
    assert.ok(rawSettingsFile.effortConstraints['claude-acp::westlakehpc/deepseek-v4.1-flash'].rejected.includes('max'));
    assert.equal(await fs.readFile(claudeSettingsPath, 'utf8'), originalClaudeSettings, '~/.claude/settings.json must remain untouched');

    // Attempting to choose the learned-rejected 'max' again is refused cleanly.
    await assert.rejects(
      call('conversation.configure', { conversationId: convId, configId: 'effort', value: 'max' }),
      e => e.error?.kind === 'invalid',
    );

    // 3. Retry (Turn 3) succeeds immediately on the stepped-down 'high' effort.
    await call('conversation.send', { conversationId: convId, changeId: 'eff-t3', text: 'retry now' });
    const turn3 = await until(() => call('conversation.read', { conversationId: convId }), r => r.turns.length >= 3 && r.turns.at(-1).state !== 'running');
    assert.equal(turn3.turns[2].state, 'completed');
    assert.match(turn3.turns[2].steps[0].text, /ok effort=high/);

    // 4. Switching global settings to qwen3.8-27b shows xhigh (hides max), and then switching to
    //    gemini-3-flash-preview automatically drops the carried-over 'xhigh' choice instead of failing!
    const qwenSettings = await call('conversation.settings.update', {
      expectedVersion: settings2.version,
      choices: { 'claude-acp': { model: 'westlakehpc/qwen3.8-27b', effort: 'xhigh' } },
    });
    assert.deepEqual(
      qwenSettings.offered['claude-acp'].options.find(o => o.id === 'effort').values.map(v => v.value),
      ['default', 'low', 'medium', 'high', 'xhigh'],
    );
    const geminiSettings = await call('conversation.settings.update', {
      expectedVersion: qwenSettings.version,
      choices: { 'claude-acp': { model: 'google/gemini-3-flash-preview', effort: 'xhigh' } },
    });
    assert.deepEqual(geminiSettings.choices['claude-acp'], { model: 'google/gemini-3-flash-preview' });
    assert.deepEqual(
      geminiSettings.offered['claude-acp'].options.find(o => o.id === 'effort').values.map(v => v.value),
      ['low', 'medium', 'high'],
    );

    // 5. On an open conversation, switching from qwen3.8-27b (xhigh) to gemini-3-flash-preview
    //    auto-steps effort down to 'high'.
    await call('conversation.configure', { conversationId: convId, configId: 'model', value: 'westlakehpc/qwen3.8-27b' });
    await call('conversation.configure', { conversationId: convId, configId: 'effort', value: 'xhigh' });
    const afterGemini = await call('conversation.configure', { conversationId: convId, configId: 'model', value: 'google/gemini-3-flash-preview' });
    assert.equal(afterGemini.config.effort, 'high');
    assert.deepEqual(
      afterGemini.observation.config.options.find(o => o.id === 'effort').values.map(v => v.value),
      ['low', 'medium', 'high'],
    );
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

const cwdMismatchPeer = `import { createInterface } from 'node:readline';
const out = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
let n = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line), p = r.params, reply = result => out({ id: r.id, result });
  if (!r.method) return;
  if (r.method === 'initialize') return reply({ protocolVersion: 1, agentInfo: { name: 'dsh-test', version: '1.0.0' }, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } });
  if (r.method === 'session/resume') {
    return out({ id: r.id, error: { code: -32602, message: 'Invalid params: session cwd does not match: ' + p.cwd } });
  }
  if (r.method === 'session/new') return reply({ sessionId: 'fresh-' + (++n), configOptions: [] });
  if (r.method === 'session/close') return reply({});
  if (r.method === 'session/prompt') {
    const prompt = p.prompt?.[0]?.text ?? '';
    out({ method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'recovered:' + (prompt.includes('first turn') ? 'has-history' : 'no-history') }, messageId: 'm1' } } });
    return reply({ stopReason: 'end_turn' });
  }
});`;

test('ACP session/resume cwd mismatch recovers seamlessly in a fresh session with prior context', async () => {
  assert.equal(lostSession('Invalid params: session cwd does not match: /tmp/moved-project'), true);
  assert.equal(lostSession('working directory does not match'), true);
  assert.equal(lostSession('API Error: 500 upstream failure'), false);

  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-cwd-mismatch-'));
  await fs.mkdir(path.join(root, 'project'), { recursive: true });
  const peerFile = path.join(root, 'cwd-peer.mjs');
  await fs.writeFile(peerFile, cwdMismatchPeer, 'utf8');

  const startService = () => new RhoService({
    root,
    stateDir: path.join(root, '.service'),
    coreBinary: path.join(root, 'absent-core'),
    rscript: 'Rscript',
    backend: 'acp',
    acpCommand: { file: process.execPath, args: [peerFile] },
  }).start();

  let service = await startService();
  try {
    const operator = new CheckedClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const project = await operator.call('project.open', { path: 'project' });
    const call = (method, body = {}) => person.call(method, { projectId: project.id, ...body });
    const until = async (read, predicate) => {
      for (let i = 0; i < 200; i++) {
        const r = await read();
        if (predicate(r)) return r;
        await new Promise(r => setTimeout(r, 15));
      }
      throw new Error('Condition not reached.');
    };

    const started = await call('conversation.start', { changeId: 'cwd-t1', text: 'first turn', backend: 'acp' });
    const convId = started.conversation.conversationId;
    const t1 = await until(() => call('conversation.read', { conversationId: convId }), r => r.turns[0].state !== 'running');
    assert.equal(t1.turns[0].state, 'completed');
    const originalSession = t1.conversation.sessionId;
    assert.equal(originalSession, 'fresh-1');

    // Restart Rho so the next turn must call session/resume, which fails with "session cwd does not match".
    await service.close();
    service = await startService();
    const person2 = new BrowserClient({ url: service.url });
    const call2 = (method, body = {}) => person2.call(method, { projectId: project.id, ...body });

    await call2('conversation.send', { conversationId: convId, changeId: 'cwd-t2', text: 'follow up after project move' });
    const t2 = await until(() => call2('conversation.read', { conversationId: convId }), r => r.turns.length >= 2 && r.turns[1].state !== 'running');
    assert.equal(t2.turns[1].state, 'completed', `Expected auto-recovery, got: ${t2.turns[1].problem}`);
    assert.equal(t2.turns[1].continued?.earlier, originalSession);
    assert.match(t2.turns[1].steps[0].text, /recovered:has-history/);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
