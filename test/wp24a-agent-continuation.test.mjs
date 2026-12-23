import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync as Database } from 'node:sqlite';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { locateProducerAcpCommand, packExternalContinuation } from '../dist/conversations.js';

const acpPeerScript = `import fs from 'node:fs';
import readline from 'node:readline';
const out = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
let sid = 'acp-new-1';
readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const r = JSON.parse(line);
  const reply = result => out({ id: r.id, result });
  if (r.method && process.env.WP24A_LOG) {
    fs.appendFileSync(process.env.WP24A_LOG, JSON.stringify({
      method: r.method,
      sessionId: r.params?.sessionId ?? null,
      promptText: r.params?.prompt?.map(x => x.text ?? '').join('\\n') ?? null,
    }) + '\\n');
  }
  if (r.method === 'initialize') {
    reply({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, resume: {} } },
      agentInfo: { name: process.env.WP24A_AGENT_NAME || 'StubAgent', version: '1.0.0' },
    });
  } else if (r.method === 'session/new') {
    reply({ sessionId: sid });
  } else if (r.method === 'session/load') {
    sid = r.params.sessionId;
    reply({});
  } else if (r.method === 'session/fork') {
    sid = 'forked-' + r.params.sessionId;
    reply({ sessionId: sid });
  } else if (r.method === 'session/prompt') {
    out({
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Replied in ' + sid }, messageId: 'm1' } },
    });
    reply({ stopReason: 'end_turn' });
  }
});
`;

async function waitDone(call, conversationId) {
  for (let i = 0; i < 60; i++) {
    const read = await call('conversation.read', { conversationId });
    const last = read.turns.at(-1);
    if (last && last.state !== 'running') return read;
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for conversation turn to settle');
}

test('WP24A-1: OpenCode v2 SQLite sessions auto-discover `acp:opencode` and support native in-place resume & ACP fork', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp24a-opencode-')));
  const opencodeData = path.join(root, 'opencode-data');
  const fakeBin = path.join(root, 'bin');
  const peerFile = path.join(root, 'peer.mjs');
  const logFile = path.join(root, 'acp-log.jsonl');
  await fs.mkdir(path.join(root, 'project'), { recursive: true });
  await fs.mkdir(opencodeData, { recursive: true });
  await fs.mkdir(fakeBin, { recursive: true });
  await fs.writeFile(peerFile, acpPeerScript);

  // Create executable stub `opencode` in isolated PATH so test exercises auto-detection deterministically.
  const stubOc = path.join(fakeBin, 'opencode');
  await fs.writeFile(stubOc, `#!/bin/sh\nWP24A_AGENT_NAME=OpenCode exec "${process.execPath}" "${peerFile}" "$@"\n`, { mode: 0o755 });

  const prevEnv = {
    PATH: process.env.PATH,
    OPENCODE_DATA_DIR: process.env.OPENCODE_DATA_DIR,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    CODEX_HOME: process.env.CODEX_HOME,
    ANTIGRAVITY_DATA_DIR: process.env.ANTIGRAVITY_DATA_DIR,
    WP24A_LOG: process.env.WP24A_LOG,
  };
  process.env.PATH = `${fakeBin}:${prevEnv.PATH ?? ''}`;
  process.env.OPENCODE_DATA_DIR = opencodeData;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'no-claude');
  process.env.CODEX_HOME = path.join(root, 'no-codex');
  process.env.ANTIGRAVITY_DATA_DIR = path.join(root, 'no-agy');
  process.env.WP24A_LOG = logFile;

  const service = await new RhoService({ root, stateDir: path.join(root, '.service'), coreBinary: '/missing', rscript: '/missing', example: false }).start();
  t.after(async () => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await admin.call('project.open', { path: 'project' });
  const person = new BrowserClient({ url: service.url });
  const call = (m, b = {}) => person.call(m, { projectId: p.id, ...b });

  // Seed OpenCode v2 SQLite database with one completed session and one active running session.
  const db = new Database(path.join(opencodeData, 'opencode.db'));
  try {
    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, title TEXT, directory TEXT NOT NULL, parent_id TEXT,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT, data TEXT NOT NULL, time_created INTEGER NOT NULL
      );
    `);
    const now = Date.now();
    db.prepare('INSERT INTO session_v2 (id, title, directory, time_created, time_updated) VALUES (?, ?, ?, ?, ?)').run(
      'ses_oc_idle', 'OpenCode QC Audit', p.root, now - 60000, now - 30000,
    );
    db.prepare('INSERT INTO session_message (id, session_id, type, data, time_created) VALUES (?, ?, ?, ?, ?)').run(
      'm1', 'ses_oc_idle', 'user', JSON.stringify({ role: 'user', text: 'Audit volcano.csv' }), now - 50000,
    );
    db.prepare('INSERT INTO session_message (id, session_id, type, data, time_created) VALUES (?, ?, ?, ?, ?)').run(
      'm2', 'ses_oc_idle', 'assistant', JSON.stringify({ role: 'assistant', completed: true, parts: [{ type: 'text', text: 'QC passed.' }] }), now - 40000,
    );
    db.prepare('INSERT INTO session_v2 (id, title, directory, time_created, time_updated) VALUES (?, ?, ?, ?, ?)').run(
      'ses_oc_busy', 'OpenCode Running Turn', p.root, now - 10000, now - 500,
    );
    db.prepare('INSERT INTO session_message (id, session_id, type, data, time_created) VALUES (?, ?, ?, ?, ?)').run(
      'm3', 'ses_oc_busy', 'user', JSON.stringify({ role: 'user', text: 'Long fit' }), now - 5000,
    );
  } finally {
    db.close();
  }

  const { sessions } = await call('agent.sessions.list');
  const ocIdle = sessions.find(s => s.sessionId === 'ses_oc_idle');
  const ocBusy = sessions.find(s => s.sessionId === 'ses_oc_busy');
  assert.ok(ocIdle, 'OpenCode idle session discovered');
  assert.equal(ocIdle.continueWith, 'acp:opencode', 'OpenCode session resolves auto-detected acp:opencode backend');
  assert.ok(ocBusy, 'OpenCode running session discovered');
  assert.ok(ocBusy.open, 'OpenCode running session reports open lock held elsewhere');

  // 1. In-place continuation on busy OpenCode session is refused; ACP fork copy succeeds!
  await assert.rejects(
    () => call('conversation.start', { changeId: 'oc-busy-inplace', text: 'Interrupt?', continue: { session: ocBusy.id, copy: false } }),
    e => (e.error?.kind ?? e.kind) === 'condition',
  );
  const forked = await call('conversation.start', {
    changeId: 'oc-busy-fork',
    text: 'Branch a parallel check.',
    continue: { session: ocBusy.id, copy: true },
  });
  const forkedDone = await waitDone(call, forked.conversation.conversationId);
  assert.equal(forkedDone.turns[0].state, 'completed');
  assert.equal(forkedDone.conversation.sessionId, 'forked-ses_oc_busy');

  // 2. Native in-place continuation on idle OpenCode session uses session/load on ses_oc_idle!
  const resumed = await call('conversation.start', {
    changeId: 'oc-idle-resume',
    text: 'Now check FDR < 0.05.',
    continue: { session: ocIdle.id, copy: false },
  });
  const resumedDone = await waitDone(call, resumed.conversation.conversationId);
  assert.equal(resumedDone.turns[0].state, 'completed');
  assert.equal(resumedDone.conversation.sessionId, 'ses_oc_idle');

  const logLines = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.ok(logLines.some(e => e.method === 'session/fork' && e.sessionId === 'ses_oc_busy'), 'expected ACP session/fork');
  assert.ok(logLines.some(e => e.method === 'session/load' && e.sessionId === 'ses_oc_idle'), 'expected ACP session/load');
});

test('WP24A-2: Antigravity supports Desktop context-fork handoff (without agy CLI) AND native agy acp continuation (with agy CLI)', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp24a-agy-')));
  const agyData = path.join(root, 'antigravity');
  const fakeHome = path.join(root, 'empty-home');
  const peerFile = path.join(root, 'peer.mjs');
  const logFile = path.join(root, 'agy-log.jsonl');
  await fs.mkdir(path.join(root, 'project'), { recursive: true });
  await fs.mkdir(fakeHome, { recursive: true });
  await fs.writeFile(peerFile, acpPeerScript);

  const prevEnv = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    ANTIGRAVITY_DATA_DIR: process.env.ANTIGRAVITY_DATA_DIR,
    OPENCODE_DATA_DIR: process.env.OPENCODE_DATA_DIR,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    CODEX_HOME: process.env.CODEX_HOME,
    WP24A_LOG: process.env.WP24A_LOG,
  };
  process.env.HOME = fakeHome;
  process.env.ANTIGRAVITY_DATA_DIR = agyData;
  process.env.OPENCODE_DATA_DIR = path.join(root, 'no-oc');
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'no-claude');
  process.env.CODEX_HOME = path.join(root, 'no-codex');
  process.env.WP24A_LOG = logFile;

  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.service'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: false,
    agentBackend: 'acp',
    acpCommand: { file: process.execPath, args: [peerFile] },
  }).start();
  t.after(async () => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await admin.call('project.open', { path: 'project' });
  const person = new BrowserClient({ url: service.url });
  const call = (m, b = {}) => person.call(m, { projectId: p.id, ...b });

  // Seed Antigravity Desktop session transcript.
  const agyId = 'd4e5f6a7-1111-4222-8333-444455556666';
  await fs.mkdir(path.join(agyData, 'brain', agyId, '.system_generated', 'logs'), { recursive: true });
  const db = new Database(path.join(agyData, 'conversation_summaries.db'));
  try {
    db.exec(`CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", preview TEXT NOT NULL DEFAULT "",
      step_count INTEGER NOT NULL DEFAULT 0, last_modified_time DATETIME NOT NULL, workspace_uris TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT "", source TEXT NOT NULL DEFAULT "", parent_conversation_id TEXT NOT NULL DEFAULT "", nesting_depth INTEGER NOT NULL DEFAULT 0
    )`);
    db.prepare(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      agyId, 'Antigravity Differential Expression', 'Check padj', 2, '2026-12-13 10:00:00+00:00', JSON.stringify([pathToFileURL(p.root).href]), 'CASCADE_RUN_STATUS_IDLE', '', '', 0,
    );
  } finally {
    db.close();
  }
  const transcriptFile = path.join(agyData, 'brain', agyId, '.system_generated', 'logs', 'transcript_full.jsonl');
  const at = s => new Date(Date.now() - 3600_000 + s * 1000).toISOString();
  const transcriptContent = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: at(0), content: '<USER_REQUEST>\n/plan Inspect DESeq2 results in results.csv.\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at(5), content: 'TP53 has log2FC=2.4, padj=1e-6.' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n';
  await fs.writeFile(transcriptFile, transcriptContent);
  const past = new Date(Date.now() - 3600_000);
  await fs.utimes(transcriptFile, past, past);

  // Topology B (no agy binary on PATH): continueWith === null, but context-fork succeeds cleanly!
  const listNoAgy = await call('agent.sessions.list');
  const agy = listNoAgy.sessions.find(s => s.sessionId === agyId);
  assert.ok(agy);
  assert.equal(agy.continueWith, null);

  const forked = await call('conversation.start', {
    changeId: 'agy-context-fork-1',
    text: 'Now generate a volcano plot.',
    backend: 'acp',
    continue: { session: agy.id, copy: true, mode: 'context-fork' },
  });
  const forkedDone = await waitDone(call, forked.conversation.conversationId);
  assert.equal(forkedDone.turns[0].state, 'completed');
  assert.equal(forkedDone.conversation.origin?.producer, 'antigravity');
  assert.equal(forkedDone.conversation.origin?.copyOf, agyId);
  assert.equal(forkedDone.conversation.origin?.mode, 'context-fork');

  // Verify 4-priority anti-injection context seed was delivered with leading slash escaped and original transcript untouched.
  const logsB = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  const promptCall = logsB.find(e => e.method === 'session/prompt');
  assert.ok(promptCall?.promptText?.includes('[Prior conversation record'));
  assert.ok(promptCall?.promptText?.includes('TP53 has log2FC=2.4'));
  assert.ok(promptCall?.promptText?.includes('/\u2060plan'), 'leading slash in prior user turn must be escaped');
  assert.equal(await fs.readFile(transcriptFile, 'utf8'), transcriptContent, 'original Antigravity transcript must remain untouched');

  // Topology A: install `agy` CLI into fakeHome/.antigravity/bin -> auto-discovers `acp:antigravity` & runs native session/load!
  const agyBinDir = path.join(fakeHome, '.antigravity', 'bin');
  await fs.mkdir(agyBinDir, { recursive: true });
  await fs.writeFile(path.join(agyBinDir, 'agy'), `#!/bin/sh\nWP24A_AGENT_NAME=Antigravity exec "${process.execPath}" "${peerFile}" "$@"\n`, { mode: 0o755 });

  assert.ok(locateProducerAcpCommand('antigravity')?.file.endsWith('/agy'));
  const listWithAgy = await call('agent.sessions.list');
  const agyNative = listWithAgy.sessions.find(s => s.sessionId === agyId);
  assert.equal(agyNative?.continueWith, 'acp:antigravity');

  const nativeResumed = await call('conversation.start', {
    changeId: 'agy-native-resume-1',
    text: 'Continue natively via agy acp.',
    continue: { session: agyNative.id, copy: false, mode: 'native' },
  });
  const nativeDone = await waitDone(call, nativeResumed.conversation.conversationId);
  assert.equal(nativeDone.turns[0].state, 'completed');
  assert.equal(nativeDone.conversation.sessionId, agyId);
  const logsA = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.ok(logsA.some(e => e.method === 'session/load' && e.sessionId === agyId), 'expected native agy acp session/load');
});

test('WP24A-3: packExternalContinuation enforces maxContinuationBytes budget and anti-injection quote fencing', () => {
  const turns = Array.from({ length: 12 }, (_, i) => ({
    id: `t-${i + 1}`,
    at: new Date(Date.now() - (12 - i) * 1000).toISOString(),
    prompt: `/cmd${i + 1} Analyze batch ${i + 1} ` + 'x'.repeat(800),
    reply: `Batch ${i + 1} summary ` + 'y'.repeat(800),
    tools: [{ paths: [`results/batch_${i + 1}.csv`] }],
    results: [],
  }));
  const packed = packExternalContinuation(
    { session: { id: 'x-' + 'a'.repeat(64), sessionId: 'agy-big', producer: 'antigravity', where: 'Antigravity' }, turns },
    { maxTextBytes: 65536, maxContinuationBytes: 4000 },
    4000,
  );
  assert.ok(Buffer.byteLength(packed) <= 4600, `packed continuation should stay bounded near 4KB (got ${Buffer.byteLength(packed)})`);
  assert.match(packed, /\[Turn 1\]/);
  assert.match(packed, /\[Turn 12\]/);
  assert.match(packed, /\/\\u2060cmd1|\/\u2060cmd1/);
  assert.match(packed, /\[Prior conversation record/);
  assert.match(packed, /Changed files so far:/);
});
