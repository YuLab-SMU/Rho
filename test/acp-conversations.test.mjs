import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { ExternalAcpObserver, readExternalAcp } from '@rho-workspace/plugin-agent/external-acp';
import { BrowserClient } from '../dist/browser.js';
import { validateResponse, responseProblems } from '../dist/contract-runtime.js';
// A Unix Host's socket lies under its project, within the socket path limit; Windows Hosts use pipes.
const shortTemp = process.platform === 'win32' ? tmpdir() : '/tmp';

// Independent protocol peer for application identity/storage/authorization checks.
const peer = `import fs from 'node:fs';
import {createInterface} from 'node:readline';
const log=v=>fs.appendFileSync(process.env.RHO_ACP_TEST_LOG,JSON.stringify(v)+'\\n');
const out=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\\n');
let active, permission;
log({kind:'process',pid:process.pid});
createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line),p=r.params,reply=result=>out({id:r.id,result});
 const update=update=>out({method:'session/update',params:{sessionId:'kept-session',update}});
 if(!r.method){log({kind:'choice',value:r.result});if(permission){out({id:permission,result:{stopReason:'end_turn'}});permission=null;}return;}
 log({kind:r.method,sessionId:p?.sessionId,text:p?.prompt?.[0]?.text,mcp:p?.mcpServers?.[0]?.env?.find(x=>x.name==='RHO_AGENT_CONNECTION')?.value,plugins:p?._meta?.claudeCode?.options?.plugins,...(r.method==='session/new'?{maxTurns:p?._meta?.claudeCode?.options?.maxTurns}:{})});
 if(r.method==='initialize')return reply({protocolVersion:1,agentCapabilities:{loadSession:true}});
 // Only when a test names one: a permission mode as Claude's adapter offers it, opened in that mode.
 const mode=v=>({id:'mode',name:'Mode',category:'mode',type:'select',currentValue:v,options:['default','acceptEdits','plan','auto'].map(value=>({value,name:value}))});
 if(r.method==='session/new')return reply({sessionId:'kept-session',...(process.env.RHO_ACP_MODE?{configOptions:[mode(process.env.RHO_ACP_MODE)]}:{})});
 if(r.method==='session/set_config_option'){log({kind:'set',configId:p.configId,value:p.value});return reply({configOptions:[mode(p.value)]});}
 if(r.method==='session/load'){update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'HISTORY'}});return reply({});}
 if(r.method==='session/cancel'){if(active)out({id:active,result:{stopReason:'cancelled'}});active=null;permission=null;return;}
 if(r.method==='session/prompt'){
  active=r.id;const text=p.prompt[0].text.split('\\n\\n<rho_')[0];update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'kept '+text},messageId:'answer'});
  if(text==='archive')update({sessionUpdate:'agent_message_chunk',messageId:'answer',content:{type:'text',text:'一'.repeat(3000)+'REAL_END'}});
  if(text==='observe'){
    update({sessionUpdate:'tool_call',toolCallId:'notes',title:'Read',status:'completed',locations:[{path:process.cwd()+'/project-notes.md'}]});
    update({sessionUpdate:'plan',entries:[{content:'Initial plan',status:'in_progress',priority:'medium'}]});
    setTimeout(()=>update({sessionUpdate:'plan',entries:[{content:'Idle replacement 你好',status:'completed',priority:'medium'}]}),100);
  }
  if(text==='write'){fs.mkdirSync('results',{recursive:true});fs.writeFileSync('results/out.csv','a\\n1\\n');fs.rmSync('old.txt',{force:true});}
  if(text==='command'||text==='command-large'){
    update({sessionUpdate:'tool_call',toolCallId:'cmd',title:'Terminal',kind:'execute',status:'pending'});
    setTimeout(()=>update({sessionUpdate:'tool_call_update',toolCallId:'cmd',title:'rtk Rscript model.R',rawInput:{command:'rtk Rscript model.R'}}),60);
    return setTimeout(()=>{update({sessionUpdate:'tool_call_update',toolCallId:'cmd',_meta:{terminal_output:{terminal_id:'cmd',data:text==='command'?'fitted 你好\\n':Array.from({length:20},(_,i)=>'line '+i+' '+'x'.repeat(90)).join('\\n')}}});
      update({sessionUpdate:'tool_call_update',toolCallId:'cmd',status:'completed',_meta:{terminal_exit:{terminal_id:'cmd',exit_code:0,signal:null}}});active=null;reply({stopReason:'end_turn'});},140);
  }
  if(text==='drop')return process.exit(7);
  if(text==='limit'){active=null;return out({id:r.id,error:{code:-32603,message:'Reached maximum number of turns (64)'}});}
  if(text==='gone-prompt'){active=null;return out({id:r.id,error:{code:-32603,message:'session not found'}});}
  if(text==='wait')return;
  if(text==='stress'){
    for(let i=0;i<1000;i++) update({sessionUpdate:'tool_call',toolCallId:'big'+i,kind:'execute',title:'Run',rawInput:{command:'x'.repeat(7800)},status:'completed'});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'y'.repeat(70000)},messageId:'final'});
  }
  if(text==='large-config'){
    update({sessionUpdate:'config_option_update',configOptions:Array.from({length:12},(_,i)=>({id:'model'+i,name:'Model',type:'select',currentValue:'0',options:Array.from({length:256},(_,j)=>({name:'Option',value:''+j,description:'a'.repeat(220)}))}))});
    update({sessionUpdate:'plan',entries:[{content:'Recovered',priority:'high',status:'completed'}]});
  }
  if(text==='stress'||text==='permission'){permission=r.id;out({id:'permission',method:'session/request_permission',params:{sessionId:'kept-session',toolCall:{toolCallId:'write',title:'Write notes',rawInput:{file_path:'notes.txt'}},options:[{optionId:text==='stress'?'"'.repeat(256):'yes',kind:'allow_once',name:'Allow once'},{optionId:'no',kind:'reject_once',name:'Reject'}]}});return;}
  active=null;return reply({stopReason:'end_turn'});
 }
});`;
async function setup(root, budgets = {}, env = {}) {
  const file = path.join(root, 'peer.mjs'), log = path.join(root, 'calls.jsonl');
  await fs.writeFile(file, peer); await fs.mkdir(path.join(root, 'project'), { recursive: true });
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), coreBinary: path.join(root, 'absent-core'), rscript: 'Rscript',
    codexAcp: { command: { file: process.execPath, args: [file] }, env: { RHO_ACP_TEST_LOG: log } },
    claudeAcp: { command: { file: process.execPath, args: [file] }, env: { HOME: root, USERPROFILE: root, ANTHROPIC_BASE_URL: '', RHO_CLAUDE_PREFERRED_MODE: '', RHO_ACP_TEST_LOG: log, ...env } }, conversations: { stopGraceMs: 200, ...budgets } }).start();
  const operator = new CheckedClient({ url: service.url, token: service.adminToken }), person = new BrowserClient({ url: service.url });
  const project = await operator.call('project.open', { path: 'project' });
  return { service, operator, person, project,
    call: (method, body) => person.call(method, { projectId: project.id, ...body }),
    async calls() { return (await fs.readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse); },
    async record(id) { return service.plugins.records.get(project.id).conversations.load(id); },
    async wait(id, predicate) { for (let i = 0; i < 200; i++) { const r = await person.call('conversation.read', { projectId: project.id, conversationId: id }); if (predicate(r)) return r; await new Promise(r => setTimeout(r, 15)); } throw new Error('ACP conversation did not reach expected state'); }
  };
}
const ended = r => r.turns.at(-1).state !== 'running';
test('a confirmed Agent turn limit can be continued once as a linked new message; unknown and stale turns cannot', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-limit-')); let f = await setup(root);
  try {
    const first = await f.call('conversation.start', { changeId: 'limit-first', text: 'limit' }), id = first.conversation.conversationId;
    const limited = await f.wait(id, ended);
    assert.equal(limited.turns[0].state, 'failed');
    assert.match(limited.turns[0].problem, /Reached maximum number of turns \(64\)/);
    assert.equal(limited.conversation.turnLimit, true, JSON.stringify(limited.turns[0].problem));
    const original = (await f.record(id)).turns[0];
    await f.service.close(); f = await setup(root);
    assert.equal((await f.call('conversation.read', { conversationId: id })).conversation.turnLimit, true);
    assert.equal((await f.calls()).filter(x => x.kind === 'process').length, 1, 'reading does not start an Agent');
    const next = { conversationId: id, changeId: 'continue-limit', continuationOf: original.id, text: 'Continue unfinished work.' };
    await f.call('conversation.send', next); await f.wait(id, r => r.turns.length === 2 && ended(r));
    await f.call('conversation.send', next);
    const record = await f.record(id);
    assert.equal(record.turns[0].changeId, original.changeId);
    assert.equal(record.turns[1].continuationOf, original.id);
    assert.equal((await f.calls()).filter(x => x.kind === 'session/prompt').length, 2, 'a repeated continuation identity does not send twice');
    assert.match((await f.calls()).filter(x => x.kind === 'session/prompt').at(-1).text, /Original task:\nlimit/);
    await assert.rejects(f.call('conversation.send', { ...next, changeId: 'stale-continuation' }), e => e.error.kind === 'condition');
    await f.call('conversation.send', { conversationId: id, changeId: 'lost', text: 'drop' }); await f.wait(id, ended);
    await assert.rejects(f.call('conversation.send', { conversationId: id, changeId: 'unknown-continuation', continuationOf: 't3', text: 'Continue unfinished work.' }), e => e.error.kind === 'condition');
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test('a new Claude session runs in Auto without a step or wall cap unless the person or a configuration sets them', async () => {
  const roots = [await fs.mkdtemp(path.join(shortTemp, 'rho-acp-auto-')), await fs.mkdtemp(path.join(shortTemp, 'rho-acp-capped-'))];
  let f = await setup(roots[0], {}, { RHO_ACP_MODE: 'default' });
  try {
    const first = await f.call('conversation.start', { changeId: 'auto-first', text: 'hello' });
    await f.wait(first.conversation.conversationId, ended);
    const chosen = await f.call('conversation.start', { changeId: 'auto-chosen', text: 'hello', config: { mode: 'plan' } });
    await f.wait(chosen.conversation.conversationId, ended);
    assert.deepEqual((await f.calls()).filter(x => x.kind === 'session/new').map(x => x.maxTurns), [undefined, undefined]);
    assert.deepEqual((await f.calls()).filter(x => x.kind === 'set').map(x => [x.configId, x.value]), [['mode', 'auto'], ['mode', 'plan']], 'Manual becomes Auto; a chosen mode stays');
    await f.service.close(); f = await setup(roots[1], { maxAgentTurns: 64 }, { RHO_ACP_MODE: 'acceptEdits' });
    const capped = await f.call('conversation.start', { changeId: 'auto-capped', text: 'hello' });
    await f.wait(capped.conversation.conversationId, ended);
    assert.deepEqual((await f.calls()).filter(x => x.kind === 'session/new').map(x => x.maxTurns), [64]);
    assert.deepEqual((await f.calls()).filter(x => x.kind === 'set'), [], 'a mode from the Agent\'s own settings stays');
  } finally { await f.service.close(); for (const root of roots) await fs.rm(root, { recursive: true, force: true }); }
});
test('a session error after a prompt was sent never automatically sends it in a new session', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-sent-')); let f = await setup(root);
  try {
    const started = await f.call('conversation.start', { changeId: 'sent-once', text: 'gone-prompt' });
    const id = started.conversation.conversationId;
    const result = await f.wait(id, ended);
    assert.equal(result.turns[0].state, 'unknown');
    assert.equal((await f.calls()).filter(x => x.kind === 'session/prompt').length, 1);
    assert.equal((await f.calls()).filter(x => x.kind === 'session/new').length, 1);
    assert.equal(result.turns[0].continued, undefined);
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test('Rho keeps ACP message identities, one grant per connection and the original session across loss/restart', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-ledger-')); let f = await setup(root);
  try {
    const first = await f.call('conversation.start', { changeId: 'first', text: 'hello 你好' }), id = first.conversation.conversationId;
    await f.wait(id, ended);
    const firstPrompt = (await f.calls()).find(x => x.kind === 'session/prompt');
    assert.ok(firstPrompt.text.startsWith('hello 你好') && firstPrompt.text.includes('<rho_session_context '));
    const session = (await f.record(id)).acpSessionId;
    assert.equal(session, 'kept-session'); assert.equal((await f.record(id)).nativeSessionId, null);
    const file = (await f.calls()).find(x => x.kind === 'session/new').mcp, grant = await fs.readFile(file, 'utf8');
    // The session loads one plugin directory with the selected plugins' native skills and hooks; it holds no credential.
    const [plugin] = (await f.calls()).find(x => x.kind === 'session/new').plugins;
    assert.equal(plugin.type, 'local'); assert.equal(plugin.skipMcpDiscovery, true); assert.ok(plugin.path.startsWith(path.join(await fs.realpath(root), '.service', 'claude-plugins') + path.sep));
    const hooks = JSON.parse(await fs.readFile(path.join(plugin.path, 'hooks/hooks.json'), 'utf8')).hooks.PreToolUse;
    assert.equal(hooks[0].matcher, 'Edit|Write|MultiEdit'); assert.match(hooks[0].hooks[0].command, /plugin-documents[\\/]dist[\\/]claude-hook\.js'$|documents[\\/]dist[\\/]claude-hook\.js'$/);
    assert.match(await fs.readFile(path.join(plugin.path, 'skills/documents/SKILL.md'), 'utf8'), /^---\nname: documents\ndescription: "Change a project file/);
    const written = await fs.readdir(plugin.path, { recursive: true });
    for (const name of written.filter(n => n.endsWith('.json') || n.endsWith('.md'))) assert.ok(!(await fs.readFile(path.join(plugin.path, name), 'utf8')).includes(JSON.parse(grant).token));
    await f.call('conversation.send', { conversationId: id, changeId: 'second', text: 'second' }); await f.wait(id, ended);
    assert.equal(await fs.readFile(file, 'utf8'), grant, 'a persistent MCP process keeps its original credential');
    assert.equal((await f.calls()).filter(x => x.kind === 'process').length, 1);
    assert.equal((await f.call('conversation.start', { changeId: 'first', text: 'hello 你好' })).conversation.conversationId, id);
    await assert.rejects(f.call('conversation.send', { conversationId: id, changeId: 'second', text: 'changed' }), e => e.error.kind === 'conflict');
    await f.call('conversation.send', { conversationId: id, changeId: 'lost', text: 'drop' });
    const lost = await f.wait(id, ended); assert.equal(lost.turns.at(-1).state, 'unknown'); assert.match(lost.turns.at(-1).steps[0].text, /kept drop/);
    await f.call('conversation.send', { conversationId: id, changeId: 'lost', text: 'drop' });
    assert.equal((await f.calls()).filter(x => x.kind === 'session/prompt').length, 3);
    await f.service.close(); f = await setup(root);
    assert.equal((await f.call('conversation.read', { conversationId: id })).turns.at(-1).state, 'unknown');
    assert.equal((await f.calls()).filter(x => x.kind === 'process').length, 1, 'reads after restart start nothing');
    await f.call('conversation.send', { conversationId: id, changeId: 'next', text: 'continue explicitly' });
    const recovered = await f.wait(id, ended);
    assert.equal(recovered.turns.length, 4); assert.equal(recovered.turns.at(-1).state, 'completed');
    assert.ok(!JSON.stringify(recovered).includes('HISTORY'));
    assert.equal((await f.record(id)).acpSessionId, session);
    assert.equal((await f.calls()).filter(x => x.kind === 'session/new').length, 1);
    assert.deepEqual((await f.calls()).filter(x => x.kind === 'session/load').map(x => x.sessionId), [session]);
    await assert.rejects(fs.stat(path.join(f.project.root, '.rho/host.sock')), { code: 'ENOENT' });
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test('project work links session reports to current files and the single notes buffer; reads never connect', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-work-')); let f = await setup(root, { idleMs: 500 });
  try {
    const empty = await f.call('project.work.read', {});
    assert.deepEqual(empty.sessions, []); assert.equal(empty.native.state, 'unavailable'); assert.equal((await f.calls()).length, 0);
    const note = await f.call('project.openFile', { path: 'project-notes.md', compositionId: 'notes', expectedVersion: 0, changeId: 'open-notes' });
    const again = await f.call('project.openFile', { path: 'project-notes.md', compositionId: 'notes', expectedVersion: note.composition.version, changeId: 'open-again' });
    assert.equal(note.document.id, again.document.id); assert.equal(note.viewId, again.viewId);
    await fs.writeFile(path.join(f.project.root, 'project-notes.md'), 'Human instruction 你好');
    const started = await f.call('conversation.start', { changeId: 'observe', text: 'observe' }), id = started.conversation.conversationId;
    const idle = await f.wait(id, r => r.observation?.plan?.entries[0]?.content === 'Idle replacement 你好');
    assert.equal(idle.turns.length, 1); assert.equal(idle.turns[0].state, 'completed'); assert.equal(idle.observation.connected, true);
    const work = await f.call('project.work.read', {});
    assert.equal(work.sessions[0].conversationId, id); assert.equal(work.notes.documentId, note.document.id);
    assert.equal(work.files[0].state, 'observed'); assert.equal(work.files[0].references[0].session, work.sessions[0].id);
    assert.equal(work.sessions[0].observation.plan.entries[0].content, 'Idle replacement 你好');
    await f.call('conversation.send', { conversationId: id, changeId: 'next', text: 'next' }); await f.wait(id, ended);
    await f.wait(id, r => !r.observation.connected);
    assert.equal((await f.record(id)).turns.length, 2, 'idle projection flush cannot overwrite a newer turn');
    // Operator access is deliberately insufficient for a local person's conversation.
    await assert.rejects(f.operator.call('project.work.read', { projectId: f.project.id }));
    await f.service.close(); f = await setup(root);
    const before = (await f.calls()).length, retained = await f.call('project.work.read', {});
    assert.equal(retained.sessions[0].observation.connected, false); assert.equal((await f.calls()).length, before);
    assert.equal(retained.sessions[0].observation.plan.entries[0].content, 'Idle replacement 你好');
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test('a message records the project files that changed on disk while it ran, and says when the comparison was partial', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-files-')); let f = await setup(root);
  try {
    await fs.writeFile(path.join(f.project.root, 'old.txt'), 'old'); await fs.writeFile(path.join(f.project.root, 'kept.txt'), 'kept');
    const id = (await f.call('conversation.start', { changeId: 'files', text: 'write' })).conversation.conversationId;
    // The turn ends when the Agent answers; the folder comparison is attached just after.
    const settled = r => ended(r) && !!r.turns.at(-1).files;
    const files = (await f.wait(id, settled)).turns.at(-1).files;
    assert.deepEqual(files.changed.map(c => [c.path, c.change, c.bytes]), [['results/out.csv', 'added', 4], ['old.txt', 'removed', null]]);
    assert.equal(files.partial, false); assert.equal(files.omitted, 0);
    await f.service.close();
    f = await setup(root, { maxComparedFiles: 1 });
    await fs.writeFile(path.join(f.project.root, 'old.txt'), 'again');
    const next = (await f.call('conversation.start', { changeId: 'partial', text: 'write' })).conversation.conversationId;
    const partial = (await f.wait(next, settled)).turns.at(-1).files;
    assert.equal(partial.partial, true, 'a comparison stopped at its limit says so');
    assert.ok(partial.changed.every(c => c.change !== 'removed'), 'nothing is called removed from a partial comparison');
  } finally { await f.service.close(); }
});

test('a command step keeps when it started, its exit code and what it printed; a full message gives up the output first', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-command-')); let f = await setup(root);
  try {
    const id = (await f.call('conversation.start', { changeId: 'command', text: 'command' })).conversation.conversationId;
    await f.wait(id, ended);
    const read = await f.call('conversation.read', { conversationId: id });
    assert.ok(validateResponse('conversation.read', read), JSON.stringify(responseProblems('conversation.read')));
    const step = read.turns.at(-1).steps.find(s => s.id === 'cmd');
    assert.equal(step.detail, 'rtk Rscript model.R'); assert.equal(step.outcome, 'returned'); assert.equal(step.exitCode, 0);
    assert.deepEqual(step.output, { text: 'fitted 你好', lines: 1, bytes: 13, cut: false });
    const ran = Date.parse(step.at) - Date.parse(step.startedAt), reported = Date.parse(step.at) - Date.parse(read.turns.at(-1).startedAt);
    assert.ok(ran >= 50 && ran <= reported - 40, 'the step ran from when its command was named, not from when the Agent began writing it: ' + ran + ' of ' + reported);
    await f.service.close();
    f = await setup(root, { maxTurnBytes: 2048 });
    const full = (await f.call('conversation.start', { changeId: 'large', text: 'command-large' })).conversation.conversationId;
    const kept = (await f.wait(full, ended)).turns.at(-1).steps.find(s => s.id === 'cmd');
    assert.equal(kept.outcome, 'returned'); assert.equal(kept.exitCode, 0); assert.equal(kept.output, undefined);
  } finally { await f.service.close(); }
});
test('a conversation in the trash is kept whole, frees its place, cannot be continued, and is deleted only from there', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-trash-')); let f = await setup(root, { maxConversations: 2 });
  try {
    const first = (await f.call('conversation.start', { changeId: 'trash-1', text: 'hello' })).conversation.conversationId;
    await f.wait(first, ended);
    const second = (await f.call('conversation.start', { changeId: 'trash-2', text: 'wait' })).conversation.conversationId;
    // A list carries what a row shows without reading each record.
    const listed = (await f.call('conversation.list', {})).conversations.find(c => c.conversationId === first);
    assert.equal(listed.backend, 'claude-acp'); assert.equal(listed.trashedAt, null); assert.ok('usage' in listed && 'sessionId' in listed);
    await assert.rejects(f.call('conversation.start', { changeId: 'trash-3', text: 'hello' }), e => e.error?.kind === 'limit');
    await assert.rejects(f.call('conversation.trash', { conversationId: second }), e => e.error?.kind === 'conflict', 'not while the Agent answers');
    await assert.rejects(f.call('conversation.delete', { conversationId: first }), e => e.error?.kind === 'conflict', 'only from the trash');
    const trashed = await f.call('conversation.trash', { conversationId: first });
    assert.ok(trashed.conversation.trashedAt);
    assert.deepEqual((await f.call('conversation.list', {})).conversations.map(c => c.conversationId), [second]);
    assert.deepEqual((await f.call('conversation.list', { trashed: true })).conversations.map(c => c.conversationId), [first]);
    assert.ok(!(await f.person.call('observation.snapshot', { projectId: f.project.id })).conversations.some(c => c.conversationId === first), 'the project no longer lists it');
    assert.equal((await f.call('conversation.read', { conversationId: first })).turns.length, 1, 'kept whole');
    await assert.rejects(f.call('conversation.send', { conversationId: first, changeId: 'again', text: 'more' }), e => e.error?.kind === 'conflict');
    const third = (await f.call('conversation.start', { changeId: 'trash-3', text: 'hello' })).conversation.conversationId;
    await f.wait(third, ended);
    await assert.rejects(f.call('conversation.restore', { conversationId: first }), e => e.error?.kind === 'limit', 'restoring respects the limit');
    await f.call('conversation.trash', { conversationId: third });
    assert.equal((await f.call('conversation.restore', { conversationId: first })).conversation.trashedAt, null);
    const deleted = await f.call('conversation.delete', { conversationId: third });
    assert.deepEqual(deleted, { conversationId: third, deleted: true });
    await assert.rejects(f.call('conversation.read', { conversationId: third }), e => e.error?.kind === 'not_found');
    await assert.rejects(f.call('conversation.start', { changeId: 'trash-3', text: 'hello' }), e => e.error?.kind === 'conflict', 'the deleted request is not started again');
    await f.call('conversation.stop', { conversationId: second, turnId: 't1' });
    await f.wait(second, ended);
  } finally { await f.service.close(); }
});

test('Agent permission choices are scoped, conditional, retained, and cancelled with the original turn', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-choice-')), f = await setup(root);
  try {
    const first = await f.call('conversation.start', { changeId: 'first', text: 'permission' }), id = first.conversation.conversationId;
    const waiting = await f.wait(id, r => r.turns[0].permissions?.length), p = waiting.turns[0].permissions[0];
    assert.equal(p.details, 'notes.txt');
    const choice = { conversationId: id, turnId: 't1', permissionId: p.id, optionId: 'yes' };
    await assert.rejects(f.operator.call('conversation.permission', { projectId: f.project.id, ...choice }), e => e.error.kind === 'unauthorized');
    await assert.rejects(f.call('conversation.permission', { ...choice, optionId: 'forged' }), e => e.error.kind === 'invalid');
    // An actual rejected writer transaction must not acknowledge or forward a choice.
    const store = f.service.plugins.records.get(f.project.id).store;
    const bytes = store.limits.transactionBytes;
    store.limits.transactionBytes = 1;
    try {
      await assert.rejects(f.call('conversation.permission', choice));
      assert.equal((await f.call('conversation.read', { conversationId: id })).turns[0].permissions[0].state, 'pending');
      assert.equal((await f.calls()).filter(x => x.kind === 'choice').length, 0);
    } finally { store.limits.transactionBytes = bytes; }
    await f.call('conversation.permission', choice); await f.wait(id, ended); await f.call('conversation.permission', choice);
    await assert.rejects(f.call('conversation.permission', { ...choice, optionId: 'no' }), e => e.error.kind === 'conflict');
    assert.equal((await f.calls()).filter(x => x.kind === 'choice').length, 1);
    await f.call('conversation.send', { conversationId: id, changeId: 'second', text: 'permission' });
    await f.wait(id, r => r.turns.at(-1).permissions?.length);
    await f.call('conversation.stop', { conversationId: id, turnId: 't2' });
    const stopped = await f.wait(id, ended);
    assert.equal(stopped.turns.at(-1).state, 'stopped'); assert.equal(stopped.turns.at(-1).result.reason, 'cancelled');
    assert.equal(stopped.turns.at(-1).permissions[0].state, 'cancelled');
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test('connection capacity releases idle Agents without losing conversations or starting them on reads', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-acp-cap-')), f = await setup(root, { maxConnections: 1 });
  try {
    const a = (await f.call('conversation.start', { changeId: 'a', text: 'first' })).conversation.conversationId; await f.wait(a, ended);
    const b = (await f.call('conversation.start', { changeId: 'b', text: 'second' })).conversation.conversationId; await f.wait(b, ended);
    assert.equal((await f.calls()).filter(x => x.kind === 'process').length, 2);
    await f.call('conversation.read', { conversationId: a });
    assert.equal((await f.calls()).filter(x => x.kind === 'process').length, 2);
    await f.call('conversation.send', { conversationId: a, changeId: 'c', text: 'after eviction' }); await f.wait(a, ended);
    assert.equal((await f.calls()).filter(x => x.kind === 'session/load').length, 1);
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('a selected Codex backend survives restart and cannot change under an existing message identity', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-codex-ledger-')); let f = await setup(root);
  try {
    const input = { changeId: 'codex', text: 'hello', backend: 'codex-acp' };
    const first = await f.call('conversation.start', input), id = first.conversation.conversationId;
    assert.equal(first.conversation.client, 'codex'); await f.wait(id, ended);
    assert.equal((await f.record(id)).backend, 'codex-acp');
    assert.equal((await f.call('conversation.start', input)).conversation.conversationId, id);
    await assert.rejects(f.call('conversation.start', { ...input, backend: 'claude-acp' }), e => e.error.kind === 'conflict');
    await f.service.close(); f = await setup(root);
    await f.call('conversation.send', { conversationId: id, changeId: 'next', text: 'continue' }); await f.wait(id, ended);
    assert.equal((await f.calls()).filter(c => c.kind === 'session/new').length, 1);
    assert.equal((await f.calls()).filter(c => c.kind === 'session/load').length, 1);
    assert.equal((await f.call('project.work.read', {})).sessions[0].agent, 'codex');
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
test('external ACP joins the project read without acquiring input or runtime ownership', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-external-app-')); let f = await setup(root), external;
  try {
    external = new ExternalAcpObserver(f.project.root, 'codex');
    external.client({ id: 1, method: 'session/new', params: { cwd: f.project.root } });
    external.agentMessage({ id: 1, result: { sessionId: 'external-session' } });
    const work = await f.call('project.work.read', {}), entry = work.sessions[0];
    assert.equal(entry.source, 'external-acp'); assert.equal(entry.conversationId, undefined); assert.equal(entry.observation.connected, true);
    assert.equal((await f.call('observation.snapshot', {})).conversations.length, 0);
    await assert.rejects(f.call('conversation.send', { conversationId: entry.id, changeId: 'no', text: 'must not run' }));
    await f.service.close(); assert.equal(readExternalAcp(f.project.root).sessions[0].connected, true);
    f = await setup(root); assert.equal((await f.call('project.work.read', {})).sessions[0].id, entry.id); assert.equal((await f.calls()).length, 0);
  } finally { external?.close(); await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('full activity keeps a 70k answer and an independently selectable permission', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-long-')), f = await setup(root);
  try {
    const id = (await f.call('conversation.start', { changeId: 'stress', text: 'stress' })).conversation.conversationId;
    const t = (await f.wait(id, r => ended(r) || r.conversation.waitingPermission)).turns[0];
    assert.equal(t.permissions?.[0]?.state, 'pending');
    await f.call('conversation.permission',{conversationId:id,turnId:t.id,permissionId:t.permissions[0].id,optionId:'"'.repeat(256)});
    const done=(await f.wait(id,ended)).turns[0];
    assert.equal(done.state,'completed');
    assert.equal(done.steps.find(s=>s.id==='final')?.text?.length,70000);
    assert.equal(done.permissions[0].selected,'"'.repeat(256));
    assert.equal((await f.calls()).find(x=>x.kind==='choice').value.outcome.optionId,'"'.repeat(256));
  } finally { await f.service.close(); await fs.rm(root,{recursive:true,force:true}); }
});
test('observation size degrades locally and the next small update is visible', async () => {
  const root = await fs.mkdtemp(path.join(shortTemp, 'rho-config-')), f = await setup(root);
  try {
    const id = (await f.call('conversation.start', { changeId: 'config', text: 'large-config' })).conversation.conversationId;
    const page=await f.wait(id,ended);
    assert.equal(page.turns[0].state,'completed');
    assert.equal(page.observation.plan.entries[0].content,'Recovered');
    assert.ok(page.observation.omitted>0);
  } finally { await f.service.close(); await fs.rm(root,{recursive:true,force:true}); }
});

test('failed choice writes never approve, retries and repeated choices settle only once', async () => {
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-write-')), f=await setup(root);
  try {
    const id=(await f.call('conversation.start',{changeId:'pick',text:'permission'})).conversation.conversationId;
    const [permission]=(await f.wait(id,r=>r.conversation.waitingPermission)).turns[0].permissions;
    const records=f.service.plugins.records.get(f.project.id).conversations, original=records.write.bind(records);
    let fail=true;
    records.write=async(c,...args)=>{
      if(fail&&c.turns.at(-1)?.permissions?.some(p=>p.state==='selected'))throw Error('injected write failure');
      return original(c,...args);
    };
    const choose=()=>f.call('conversation.permission',{conversationId:id,turnId:'t1',permissionId:permission.id,optionId:'yes'});
    await assert.rejects(choose());
    assert.equal((await f.calls()).filter(e=>e.kind==='choice').length,0);
    assert.equal((await f.record(id)).turns[0].permissions[0].state,'pending');
    fail=false;
    await Promise.all([choose(),choose()]);
    assert.equal((await f.wait(id,ended)).turns[0].state,'completed');
    assert.equal((await f.calls()).filter(e=>e.kind==='choice').length,1);
  } finally {await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});
test('a failed terminal write is visible without changing the confirmed result or sending again',async()=>{
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-final-')),f=await setup(root);
  const records=f.service.plugins.records.get(f.project.id).conversations, original=records.write.bind(records);
  try{
    records.write=async(c,...args)=>{
      if(c.turns.at(-1)?.state==='completed')throw Error('injected terminal failure');
      return original(c,...args);
    };
    const id=(await f.call('conversation.start',{changeId:'one',text:'done'})).conversation.conversationId;
    const page=await f.wait(id,ended);
    assert.equal(page.turns[0].state,'completed'); assert.equal(page.turns[0].saveFailed,true);
    assert.equal((await f.record(id)).turns[0].state,'running');
    assert.equal((await f.calls()).filter(e=>e.kind==='session/prompt').length,1);
  }finally{records.write=original;await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});

test('a cold window appends at 200, preserves historic IDs and costs, and refuses 201 before delivery',async()=>{
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-rows-')); let f=await setup(root);
  try {
    const first={changeId:'oldest',text:'First goal'};
    const id=(await f.call('conversation.start',first)).conversation.conversationId;
    await f.wait(id,ended);
    await f.call('conversation.send',{conversationId:id,changeId:'second',text:'Second'});
    await f.wait(id,r=>r.turns.length===2&&ended(r));await f.service.close();f=await setup(root);
    const rec=f.service.plugins.records.get(f.project.id).conversations;
    const c=rec.load(id),s=rec.index().conversations.find(x=>x.conversationId===id);
    c.turns[0].result={...c.turns[0].result,costUsd:0.5};c.turns[0].model='initial-model';
    for(let i=3;i<200;i++)c.turns.push({...c.turns[1],id:'t'+i,changeId:'msg'+i,text:'old text '+i,model:null,result:null});
    c.version++;await rec.write(c,0,{...s,version:c.version,turns:199,costUsd:0.5});
    const owner=rec.records,read=owner.read,list=owner.list;
    const original=read('turn',id+'/1'),readTurns=[];
    let scans=0;
    owner.list=(kind,...args)=>{if(kind==='turn')scans++;return list(kind,...args);};
    owner.read=(kind,k)=>{if(kind==='turn')readTurns.push(k);return read(kind,k);};
    const at=await f.call('conversation.read',{conversationId:id,turnId:'t2'});
    assert.equal(at.first,1);assert.equal(at.turns[0].text,'Second');assert.equal(scans,0);
    assert.ok(readTurns.length<=2);
    const sent=await f.call('conversation.send',{conversationId:id,changeId:'last',text:'Last'});
    const priorIndex=read('conversation-directory',id);
    assert.ok(priorIndex);
    assert.equal(priorIndex.body.length,199);
    assert.equal(sent.turn.id,'t200');assert.equal(sent.conversation.costUsd,0.5);
    assert.equal(sent.conversation.model,'initial-model');
    assert.equal(scans,0);assert.ok(readTurns.length<24);
    await f.wait(id,r=>r.conversation.turns===200&&ended(r));
    const prompts=async()=>(await f.calls()).filter(v=>v.kind==='session/prompt').length;
    const n=await prompts();
    assert.equal((await f.call('conversation.start',first)).turn.id,'t1');
    assert.equal((await f.call('conversation.send',{conversationId:id,changeId:'second',text:'Second'})).turn.id,'t2');
    await assert.rejects(f.call('conversation.send',{conversationId:id,changeId:'second',text:'wrong'}),e=>e.error.kind==='conflict');
    await assert.rejects(f.call('conversation.send',{conversationId:id,changeId:'overflow',text:'Never delivered'}),e=>e.error.kind==='limit');
    assert.equal(await prompts(),n);assert.deepEqual(read('turn',id+'/1'),original);
    assert.equal(read('turn',id+'/199').body.text,'Last');
    // Simulate an older on-disk directory. Rebuilding during a read cannot write anything.
    const head=read('conversation',id),before=head.body.directory;
    assert.equal(before.last.id,'t200');
    assert.equal(priorIndex.body[1].changeId,'second');
    assert.equal(read('conversation-directory',id).version,priorIndex.version);
    assert.ok(JSON.stringify(before).length<1024, 'stream checkpoints do not rewrite a directory proportional to history');
    await owner.commit({changes:[{kind:'conversation',id,body:{...head.body,directory:{...before,version:-1}},expected:head.version}]});
    const stale=read('conversation',id);
    const old=await f.call('conversation.read',{conversationId:id,turnId:'t2'});
    assert.equal(old.turns[0].id,'t2');assert.equal(scans,0);
    assert.equal(read('conversation',id).version,stale.version);
    // A prefix edited independently of the current header cannot redirect a retry.
    const damaged=structuredClone(priorIndex.body);
    damaged[1].changeId='misdirected';
    await owner.commit({changes:[
      {kind:'conversation',id,body:head.body,expected:stale.version},
      {kind:'conversation-directory',id,parent:id,body:damaged,expected:priorIndex.version}
    ]});
    assert.equal(rec.lookup(id,'second').id,'t2');
    assert.equal(rec.lookup(id,'misdirected'),undefined);
    assert.equal(read('conversation-directory',id).body[1].changeId,'misdirected');
    const bad={...c,turns:[c.turns.at(-1)],version:head.body.version+1};
    await assert.rejects(rec.write(bad,0),{kind:'storage'});
    assert.deepEqual(read('turn',id+'/1'),original);
  } finally {await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});

test('keeping a clipped answer is explicit, scoped to its turn, atomic with the receipt and quota bounded',async()=>{
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-archive-'));
  const budget={maxAnswerBytes:1024,maxArchivedAnswerBytes:12500,maxProjectAnswerBytes:13000};
  let f=await setup(root,budget);
  try {
    const request={text:'archive',changeId:'first',keepAnswer:true};
    const id=(await f.call('conversation.start',request)).conversation.conversationId;
    const first=(await f.wait(id,ended)).turns[0];
    assert.equal(first.answerStatus,'partial');
    assert.equal(first.answerArchive.state,'saved');
    assert.ok(first.steps.at(-1).text.endsWith('REAL_END'));
    const get=()=>f.call('conversation.read',{conversationId:id,turnId:'t1',fullAnswer:true});
    assert.equal((await get()).archivedAnswer,'kept archive'+'一'.repeat(3000)+'REAL_END');
    assert.equal((await f.call('conversation.read',{conversationId:id})).archivedAnswer,undefined);
    const raw = await fetch(new URL('/api/v2/conversation.read', f.service.url), {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({projectId:f.project.id,conversationId:id,turnId:'t1'}),
    });
    const legacy=(await raw.json()).value.turns[0];
    assert.equal(legacy.answerArchive,undefined);
    assert.equal(legacy.answerStatus,undefined);
    assert.equal(legacy.structureRevision,undefined);
    assert.equal(legacy.steps.at(-1).seq,undefined);
    assert.equal(legacy.steps.at(-1).cut,true);
    assert.equal(legacy.steps.at(-1).text,first.steps.at(-1).text);
    assert.equal((await f.call('conversation.read',{conversationId:id})).turns[0].answerArchive.state,'saved');
    await f.service.close();f=await setup(root,budget);
    assert.ok((await get()).archivedAnswer.endsWith('REAL_END'));
    await f.call('conversation.send',{...request,conversationId:id,changeId:'second'});
    const second=await f.wait(id,r=>ended(r)&&r.turns.length===2);
    assert.equal(second.turns.at(-1).answerArchive.state,'capacity');
    await assert.rejects(f.call('conversation.read',{conversationId:id,turnId:'t2',fullAnswer:true}),e=>e.error.kind==='not_found');
    await f.call('conversation.send',{conversationId:id,changeId:'third',text:'archive'});
    const third=await f.wait(id,r=>ended(r)&&r.turns.length===3);assert.equal(third.turns.at(-1).answerArchive,undefined);
    assert.equal((await f.calls()).filter(v=>v.kind==='session/prompt').length,3);
    await f.call('conversation.trash',{conversationId:id});
    assert.ok((await get()).archivedAnswer.endsWith('REAL_END'));
    await f.call('conversation.delete',{conversationId:id});
    await assert.rejects(get(),e=>e.error.kind==='not_found');
    assert.equal(f.service.plugins.records.get(f.project.id).conversations.records.list('conversation-answer',id).length,0);
    assert.equal(f.service.plugins.records.get(f.project.id).conversations.records.read('conversation-directory',id),null);
  } finally {await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});

test('an archival write refusal saves the known preview without redispatch',async()=>{
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-save-')),f=await setup(root,{maxAnswerBytes:1024});
  const records=f.service.plugins.records.get(f.project.id).conversations.records,commit=records.commit;
  try {
    let attempts=0;
    records.commit=async batch=>{
      if(batch.changes.some(r=>r.kind==='conversation-answer')){
        attempts++;throw Object.assign(Error('injected local quota'),{kind:'limit'});
      }
      return commit(batch);
    };
    const id=(await f.call('conversation.start',{changeId:'known',text:'archive',keepAnswer:true})).conversation.conversationId;
    const t=(await f.wait(id,ended)).turns[0];
    assert.equal(t.state,'completed');assert.equal(t.answerArchive.state,'unavailable');
    assert.equal(attempts,1);assert.ok(t.steps.at(-1).text.endsWith('REAL_END'));
    assert.equal((await f.calls()).filter(v=>v.kind==='session/prompt').length,1);
    assert.equal(records.read('conversation-answer-index','all'),null);
  } finally {records.commit=commit;await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});

test('capacity before dispatch counts a cold prefix close to 8 MiB and still answers the old identity',async()=>{
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-bytes-'));
  let f=await setup(root);
  try {
    const original={changeId:'original',text:'first'};
    const id=(await f.call('conversation.start',original)).conversation.conversationId;
    await f.wait(id,ended);
    await f.service.close(); f=await setup(root);
    const rec=f.service.plugins.records.get(f.project.id).conversations;
    const c=rec.load(id),s=rec.index().conversations[0];
    for(let i=2;i<=41;i++)c.turns.push({...c.turns[0],id:'t'+i,changeId:'prior-'+i,
      steps:[{kind:'text',at:'2027',text:'x'.repeat(195000)}]});
    c.version++; await rec.write(c,0,{...s,turns:41,version:c.version});
    const head=rec.records.read('conversation',id);
    await assert.rejects(f.call('conversation.send',{conversationId:id,changeId:'too-big',text:'Never sent'}),
      e=>e.error?.kind==='limit'&&e.error.details.limit==='maxRecordBytes');
    assert.equal((await f.call('conversation.start',original)).turn.id,'t1');
    assert.equal(rec.records.read('conversation',id).version,head.version);
    assert.equal((await f.calls()).filter(v=>v.kind==='session/prompt').length,1);
  } finally {await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});

test('a rejected decision on an older turn can retry without rewriting the latest answer',async()=>{
  const root=await fs.mkdtemp(path.join(shortTemp,'rho-decision-')),f=await setup(root);
  const rec=f.service.plugins.records.get(f.project.id).conversations,commit=rec.records.commit;
  try {
    const id=(await f.call('conversation.start',{changeId:'a',text:'first'})).conversation.conversationId;
    await f.wait(id,ended);
    await f.call('conversation.send',{conversationId:id,changeId:'b',text:'second'});
    await f.wait(id,r=>r.turns.length===2&&ended(r));
    const req={conversationId:id,turnId:'t1',changeId:'review',decision:'accepted'};
    const latest=rec.records.read('turn',id+'/1');
    let failed=false;
    rec.records.commit=async batch=>{
      if(!failed&&batch.changes.some(r=>r.kind==='turn'&&r.id===id+'/0')){
        failed=true;throw Object.assign(Error('injected decision write failure'),{kind:'storage'});
      }
      return commit(batch);
    };
    await assert.rejects(f.call('conversation.decide',req));assert.ok(failed);
    assert.equal(rec.load(id).turns[0].decisions,undefined);
    assert.equal((await f.call('conversation.decide',req)).turn.decisions.length,1);
    assert.equal(rec.load(id).turns[0].decisions.length,1);
    assert.deepEqual(rec.records.read('turn',id+'/1'),latest);
  } finally {rec.records.commit=commit;await f.service.close();await fs.rm(root,{recursive:true,force:true});}
});
