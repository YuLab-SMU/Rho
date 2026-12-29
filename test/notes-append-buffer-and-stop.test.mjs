import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Documents } from '@rho-workspace/plugin-documents';

const distBase = process.env.RHO_TEST_DIST_DIR
  ? pathToFileURL(path.resolve(process.env.RHO_TEST_DIST_DIR) + path.sep)
  : new URL('../dist/', import.meta.url);

const { RhoService } = await import(new URL('server.js', distBase));
const { BrowserClient } = await import(new URL('browser.js', distBase));
const { RhoClient } = await import(new URL('client.js', distBase));
const { projectNotesPath } = await import(new URL('project-notes.js', distBase));
const { notesMeaning } = await import(new URL('notes-meaning.js', distBase));
const { evaluateStopCheck } = await import(new URL('graph/cli.js', distBase));

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function startFixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp12-')));
  const root = path.join(base, 'projects');
  const dir = path.join(root, 'study');
  await fs.mkdir(dir, { recursive: true });
  const service = await new RhoService({
    root,
    stateDir: path.join(base, 'state'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: false,
    port: 0,
  }).start();
  t.after(async () => {
    await service.close({ stopSessions: true });
    await fs.rm(base, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await admin.call('project.open', { path: 'study' });

  const makeAgent = async (name, { conversationId, methods } = {}) => {
    const grantFile = path.join(base, `${name}.json`);
    await service.agentConnection(
      projectId,
      name,
      grantFile,
      methods,
      undefined,
      undefined,
      conversationId ? { conversationId, label: name } : { label: name },
    );
    const client = await RhoClient.fromFile(grantFile);
    return (input) => client.call('notes.append', input);
  };

  const browser = new BrowserClient({ url: service.url });
  const callBrowser = (method, input) => browser.call(method, { projectId, ...input });

  return { base, dir, service, admin, projectId, makeAgent, browser, callBrowser };
}

function buildPdacV1Csv() {
  const lines = ['sample_id,subtype,exocrine_score'];
  for (let i = 1; i <= 140; i++) {
    const id = `PDAC-${String(i).padStart(3, '0')}`;
    lines.push(`${id},${i <= 48 ? 'classical' : 'basal'},${(1.25 + i * 0.05).toFixed(2)}`);
  }
  return lines.join('\n') + '\n';
}

function buildPdacV2Csv() {
  const lines = ['sample_id,subtype,exocrine_score'];
  for (let i = 1; i <= 48; i++) {
    const id = `PDAC-${String(i).padStart(3, '0')}`;
    lines.push(`${id},classical,0`);
  }
  return lines.join('\n') + '\n';
}

test('dirty Studio buffer: notes.append preserves human text & Undo stack, never overwrites disk, and returns buffer-sourced WP-09 checks', async (t) => {
  const f = await startFixture(t);
  await fs.mkdir(path.join(f.dir, 'results'), { recursive: true });
  await fs.writeFile(
    path.join(f.dir, 'results', 'metrics.csv'),
    'gene,delta,score,count\nTP53,-0.058,0.0581428,48\nKRAS,1.25,0.5000,30\n',
  );
  const initialDisk = '# Project notes\n\n## Intro\nBaseline project context.\n';
  await fs.writeFile(path.join(f.dir, projectNotesPath), initialDisk);

  // Human opens project-notes.md in Studio and types unsaved edits (dirty buffer).
  const opened = await f.callBrowser('document.open', { path: projectNotesPath });
  assert.equal(opened.dirty, false);
  const humanInsert = '\nHuman unsaved draft: verify TP53 sign before finalizing.\n';
  const humanDraft = await f.callBrowser('document.edit', {
    documentId: opened.id,
    expectedVersion: opened.version,
    expectedRevision: opened.revision,
    changeId: 'human-edit-1',
    undoGroup: 'human-typing',
    edits: [{ from: opened.content.length, to: opened.content.length, insert: humanInsert }],
  });
  assert.equal(humanDraft.dirty, true);
  assert.equal(await fs.readFile(path.join(f.dir, projectNotesPath), 'utf8'), initialDisk);

  // Standard Agent appends a new section with conflicting, exact, rounded, and partial-coverage findings.
  const agentAppend = await f.makeAgent('analyst-a', { conversationId: 'c-analyst-a' });
  const receipt = await agentAppend({
    changeId: 'append-dirty-1',
    title: 'TP53 and KRAS verification',
    sections: {
      keyResults: [
        '- TP53 delta is +0.058 in [results/metrics.csv](results/metrics.csv) [check gene=TP53, delta=0.058].',
        '- KRAS delta is 1.25 in [results/metrics.csv](results/metrics.csv) [check gene=KRAS, delta=1.25].',
        '- TP53 score is 0.058 in [results/metrics.csv](results/metrics.csv) [check gene=TP53, score=0.058].',
        '- TP53 score is 0.058 with 30 casual samples in [results/metrics.csv](results/metrics.csv) [check gene=TP53, score=0.058].',
      ].join('\n'),
    },
  });

  // Iron law: dirty human buffer is NEVER force-flushed to disk.
  assert.equal(receipt.savedToDisk, false);
  assert.equal(receipt.bufferDirty, true);
  assert.equal(receipt.checkSource, 'buffer');
  assert.equal(await fs.readFile(path.join(f.dir, projectNotesPath), 'utf8'), initialDisk);

  // Verify WP-09 sectionChecks ran strictly in memory with explicit `source: 'buffer'`.
  assert.equal(receipt.sectionChecks.length, 4);
  for (const sc of receipt.sectionChecks) {
    assert.equal(sc.source, 'buffer');
    assert.equal(typeof sc.line, 'number');
    assert.ok(sc.line > 1);
  }

  const [cConflict, cExact, cRounded, cPartial] = receipt.sectionChecks;
  assert.equal(cConflict.verdict, 'conflict');
  assert.equal(cConflict.status, 'conflict');
  assert.equal(cConflict.matchKind, 'conflict');
  assert.equal(cConflict.fields[0].field, 'delta');
  assert.equal(cConflict.fields[0].reported, '0.058');
  assert.equal(cConflict.fields[0].actual, '-0.058');
  assert.equal(cConflict.fields[0].matchKind, 'conflict');

  assert.equal(cExact.verdict, 'checked-scoped');
  assert.equal(cExact.status, 'match');
  assert.equal(cExact.matchKind, 'exact');

  assert.equal(cRounded.verdict, 'checked-scoped');
  assert.equal(cRounded.status, 'match');
  assert.equal(cRounded.matchKind, 'rounded');
  assert.equal(cRounded.fields[0].matchKind, 'rounded');
  assert.equal(cRounded.fields[0].reportedScale, 3);

  assert.equal(cPartial.verdict, 'incomplete');
  assert.equal(cPartial.coverage, 'partial');
  assert.ok(cPartial.uncoveredClauses.some((c) => c.includes('30') && c.includes('casual')));
  assert.ok(cPartial.incompleteReasons.length > 0);

  // Restricted notes.append-only agent still receives conflict verdict without leaking raw table literals.
  const restrictedAppend = await f.makeAgent('notes-only', {
    conversationId: 'c-notes-only',
    methods: ['notes.append'],
  });
  const restrictedReceipt = await restrictedAppend({
    changeId: 'restricted-dirty-1',
    title: 'Restricted check',
    body: '- TP53 check [check gene=TP53, delta=0.058] in [results/metrics.csv](results/metrics.csv).',
  });
  assert.equal(restrictedReceipt.savedToDisk, false);
  assert.equal(restrictedReceipt.bufferDirty, true);
  assert.equal(restrictedReceipt.checkSource, 'buffer');
  assert.equal(restrictedReceipt.sectionChecks.length, 1);
  assert.equal(restrictedReceipt.sectionChecks[0].verdict, 'conflict');
  assert.equal(restrictedReceipt.sectionChecks[0].source, 'buffer');
  assert.equal(restrictedReceipt.sectionChecks[0].fields[0].actual, undefined, 'restricted grant must not leak raw table literal');
  assert.equal(await fs.readFile(path.join(f.dir, projectNotesPath), 'utf8'), initialDisk);

  // Human's unsaved text and Undo stack remain 100% intact.
  const liveBeforeUndo = await f.callBrowser('document.read', { documentId: opened.id });
  assert.equal(liveBeforeUndo.dirty, true);
  assert.ok(liveBeforeUndo.content.includes('Human unsaved draft: verify TP53 sign before finalizing.'));
  assert.ok(liveBeforeUndo.content.includes('## TP53 and KRAS verification'));
  assert.ok(liveBeforeUndo.undo.some((u) => u.group === 'human-typing' && u.author === 'browser:local'));

  // Human selective undo (`document.undoOwn`) cleanly undoes ONLY the human's draft while keeping Agent sections.
  const afterUndoOwn = await f.callBrowser('document.undoOwn', {
    documentId: liveBeforeUndo.id,
    expectedVersion: liveBeforeUndo.version,
    expectedRevision: liveBeforeUndo.revision,
    changeId: 'human-undo-own-1',
  });
  assert.ok(!afterUndoOwn.content.includes('Human unsaved draft: verify TP53 sign before finalizing.'));
  assert.ok(afterUndoOwn.content.includes('## TP53 and KRAS verification'));
  assert.ok(afterUndoOwn.content.includes('## Restricted check'));
  assert.equal(await fs.readFile(path.join(f.dir, projectNotesPath), 'utf8'), initialDisk);

  // Operator global `document.undo` stack also stays coherent and steps back cleanly.
  const beforeGlobalUndo = await f.admin.call('document.read', { projectId: f.projectId, documentId: opened.id });
  const afterGlobalUndo = await f.admin.call('document.undo', {
    projectId: f.projectId,
    documentId: beforeGlobalUndo.id,
    expectedVersion: beforeGlobalUndo.version,
    expectedRevision: beforeGlobalUndo.revision,
    changeId: 'op-undo-1',
  });
  assert.ok(afterGlobalUndo.content.includes('Human unsaved draft: verify TP53 sign before finalizing.'));
});

test('clean notes.append persists to disk and reports scoped sectionChecks plus choice-superseded, table-transition, and stale-claim affectedDownstream', async (t) => {
  const f = await startFixture(t);
  await fs.mkdir(path.join(f.dir, 'results'), { recursive: true });
  await fs.mkdir(path.join(f.dir, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(f.dir, '.rho', 'plugins', 'snapshots'), { recursive: true });

  const pdacV1 = buildPdacV1Csv();
  const pdacV2 = buildPdacV2Csv();
  const v1Sha = sha256(pdacV1);
  await fs.writeFile(path.join(f.dir, 'results', 'pdac_v1.csv'), 'sample_id,score\ns1,1.5\n');
  await fs.writeFile(path.join(f.dir, 'results', 'pdac_v2.csv'), 'sample_id,score\ns1,2.1\n');
  await fs.writeFile(path.join(f.dir, 'results', 'pdac_scores.csv'), pdacV1);
  await fs.writeFile(path.join(f.dir, '.rho', 'plugins', 'snapshots', v1Sha), pdacV1);
  await fs.writeFile(
    path.join(f.dir, 'scripts', 'fit.R'),
    'alpha <- 0.05\ndf <- read.csv("results/pdac_scores.csv")\nwrite.csv(df, "results/pdac_scores.csv")\n',
  );

  // Round 1: Session 1 writes baseline Choice + Findings cleanly to disk.
  const agent1 = await f.makeAgent('session-1', { conversationId: 'c-round-1' });
  const r1 = await agent1({
    changeId: 'round-1-clean',
    title: 'Baseline unpaired model',
    sections: {
      choices: '- cohort-model: Use unpaired baseline [results/pdac_v1.csv](results/pdac_v1.csv) [slot: cohort-model].',
      keyResults: [
        '- Unpaired baseline score is 1.5 in [results/pdac_v1.csv](results/pdac_v1.csv) [check sample_id=s1, score=1.5].',
        '- Cohort has 140 rows in [results/pdac_scores.csv](results/pdac_scores.csv) [check @rows=140].',
      ].join('\n'),
    },
  });
  assert.equal(r1.savedToDisk, true);
  assert.equal(r1.bufferDirty, false);
  assert.equal(r1.checkSource, 'disk');
  assert.equal(r1.sectionChecks.length, 2);
  assert.ok(r1.sectionChecks.every((sc) => sc.verdict === 'checked-scoped' && sc.source === 'disk'));

  // Sync the real Work Graph once so Round 1's claim bindings are recorded in Format-4 claims-ledger.json!
  await f.admin.call('graph.read', { projectId: f.projectId });
  const diskAfterR1 = await fs.readFile(path.join(f.dir, projectNotesPath), 'utf8');
  const parsedR1 = notesMeaning(diskAfterR1, { projectId: f.projectId });
  const s1 = parsedR1.find((s) => s.conversationId === 'c-round-1');
  const pdacFinding = s1.statements.find((st) => st.kind === 'finding' && st.source.includes('pdac_scores.csv'));
  assert.ok(pdacFinding);

  // Mutate results/pdac_scores.csv on disk from v1 (140 rows) to v2 (48 rows, all exocrine_score -> 0).
  await fs.writeFile(path.join(f.dir, 'results', 'pdac_scores.csv'), pdacV2);

  // Round 2: Session 2 supersedes Round 1's Choice and checks the updated table + script parameter.
  const agent2 = await f.makeAgent('session-2', { conversationId: 'c-round-2' });
  const r2 = await agent2({
    changeId: 'round-2-clean',
    title: 'Paired model & filtered cohort check',
    sections: {
      choices: '- cohort-model: Adopt paired model [results/pdac_v2.csv](results/pdac_v2.csv) [slot: cohort-model] [supersedes: results/pdac_v1.csv].',
      keyResults: '- Filtered cohort has 48 rows with 0 nonzero exocrine scores in [results/pdac_scores.csv](results/pdac_scores.csv) using [scripts/fit.R](scripts/fit.R) [check @rows=48, @col(exocrine_score).nonzero=0, @param(alpha)=0.05].',
    },
  });

  assert.equal(r2.savedToDisk, true);
  assert.equal(r2.bufferDirty, false);
  assert.equal(r2.checkSource, 'disk');
  assert.equal(r2.sectionChecks.length, 1);
  assert.equal(r2.sectionChecks[0].verdict, 'checked-scoped');
  assert.equal(r2.sectionChecks[0].matchKind, 'exact');
  assert.equal(r2.sectionChecks[0].source, 'disk');

  // Verify affectedDownstream reports choice-superseded (Choice + Finding), table-transition (WP-10), and stale-claim!
  const superseded = r2.affectedDownstream.filter((d) => d.kind === 'choice-superseded');
  assert.ok(superseded.length >= 2, `expected superseded choice + downstream finding, got ${JSON.stringify(r2.affectedDownstream)}`);
  assert.ok(superseded.every((d) => d.source === 'disk'));
  assert.ok(superseded.some((d) => d.path === 'results/pdac_v1.csv' && /Choice/i.test(d.summary)));
  assert.ok(superseded.some((d) => d.path === 'results/pdac_v1.csv' && /Finding/i.test(d.summary)));

  const transitions = r2.affectedDownstream.filter((d) => d.kind === 'table-transition');
  assert.equal(transitions.length, 1, `expected 1 table-transition, got ${JSON.stringify(r2.affectedDownstream)}`);
  assert.equal(transitions[0].path, 'results/pdac_scores.csv');
  assert.equal(transitions[0].source, 'disk');
  assert.match(transitions[0].summary, /140 -> 48 rows/);
  assert.match(transitions[0].summary, /exocrine_score/);
  assert.match(transitions[0].summary, /collapsed to 0/i);

  const staleClaims = r2.affectedDownstream.filter((d) => d.kind === 'stale-claim');
  assert.equal(staleClaims.length, 1);
  assert.equal(staleClaims[0].path, 'results/pdac_scores.csv');
  assert.equal(staleClaims[0].line, pdacFinding.line + 1);
  assert.equal(staleClaims[0].source, 'disk');

  // Also verify mode='extend' immediately evaluates [check ...] in extended subsections.
  const ext = await agent2({
    changeId: 'round-2-extend',
    mode: 'extend',
    title: 'Follow-up check',
    body: '- Wrong row count claim [check @rows=140] in [results/pdac_scores.csv](results/pdac_scores.csv).',
  });
  assert.equal(ext.savedToDisk, true);
  assert.equal(ext.checkSource, 'disk');
  assert.ok(ext.sectionChecks.some((sc) => sc.verdict === 'conflict' && sc.source === 'disk'));
});

test('clean notes.append detects WP-10 table transitions from retained resource.register snapshots even without claims-ledger.json', async (t) => {
  const f = await startFixture(t);
  await fs.mkdir(path.join(f.dir, 'results'), { recursive: true });

  const v1 = 'id,val\na,10\nb,20\n';
  const v2 = 'id,val\na,0\n';
  const v1Sha = sha256(v1);
  await fs.writeFile(path.join(f.dir, 'results', 'small.csv'), v1);
  await f.admin.call('resource.register', {
    projectId: f.projectId,
    expectedDigest: v1Sha,
    declaration: {
      path: 'results/small.csv',
      kind: 'table',
      format: {
        encoding: 'csv',
        key: { column: 'id', namespace: 'ids' },
        columns: [
          { name: 'id', type: 'string', nullValues: [] },
          { name: 'val', type: 'number', nullValues: [] },
        ],
      },
    },
  });
  await fs.writeFile(path.join(f.dir, 'results', 'small.csv'), v2);

  const agent = await f.makeAgent('solo', { conversationId: 'c-solo' });
  const res = await agent({
    changeId: 'solo-1',
    title: 'Small table check',
    sections: {
      keyResults: '- Small table now has 1 row in [results/small.csv](results/small.csv) [check @rows=1].',
    },
  });
  assert.equal(res.savedToDisk, true);
  assert.equal(res.checkSource, 'disk');
  assert.equal(res.sectionChecks[0].verdict, 'checked-scoped');
  const tr = res.affectedDownstream.find((d) => d.kind === 'table-transition' && d.path === 'results/small.csv');
  assert.ok(tr, `expected table-transition via resources.json fallback, got ${JSON.stringify(res.affectedDownstream)}`);
  assert.equal(tr.source, 'disk');
  assert.match(tr.summary, /2 -> 1 rows/);
});

test('multi-session evaluateStopCheck strictly scopes reminders to runningConvId with zero cross-session bleed and safe empty fallback', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp12-stop-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const convDir = path.join(root, '.rho', 'rho', 'conversations');
  const annDir = path.join(root, '.rho', 'plugins', 'annotations');
  await fs.mkdir(convDir, { recursive: true });
  await fs.mkdir(annDir, { recursive: true });
  await fs.mkdir(path.join(root, 'results'), { recursive: true });

  await fs.writeFile(
    path.join(root, 'results', 'metrics.csv'),
    'gene,delta\nTP53,-0.058\nKRAS,1.25\n',
  );

  // Historical completed session has a conflict; Session A has a conflict; Session B & C are clean in notes.
  await fs.writeFile(
    path.join(root, projectNotesPath),
    [
      '# Project notes',
      '',
      '## Historical session',
      '<!-- rho:session c-hist -->',
      '### Key results',
      '- Old TP53 claim [check gene=TP53, delta=0.999] in [results/metrics.csv](results/metrics.csv).',
      '',
      '## Session A',
      '<!-- rho:session c-a -->',
      '### Key results',
      '- TP53 delta is +0.058 in [results/metrics.csv](results/metrics.csv) [check gene=TP53, delta=0.058].',
      '',
      '## Session B',
      '<!-- rho:session c-b -->',
      '### Key results',
      '- KRAS delta is 1.25 in [results/metrics.csv](results/metrics.csv) [check gene=KRAS, delta=1.25].',
      '',
      '## Session C',
      '<!-- rho:session c-c -->',
      '### Key results',
      '- KRAS delta is 1.25 in [results/metrics.csv](results/metrics.csv) [check gene=KRAS, delta=1.25].',
      '',
    ].join('\n'),
  );

  const nowIso = new Date().toISOString();
  await fs.writeFile(
    path.join(convDir, 'c-hist.json'),
    JSON.stringify({ id: 'c-hist', acpSessionId: 'sid-hist', updatedAt: nowIso, turns: [{ id: 't1', state: 'completed', sentAt: nowIso }] }),
  );
  await fs.writeFile(
    path.join(convDir, 'c-a.json'),
    JSON.stringify({ id: 'c-a', acpSessionId: 'sid-a', updatedAt: nowIso, turns: [{ id: 't1', state: 'running', sentAt: nowIso }] }),
  );
  await fs.writeFile(
    path.join(convDir, 'c-b.json'),
    JSON.stringify({ id: 'c-b', acpSessionId: 'sid-b', updatedAt: nowIso, turns: [{ id: 't1', state: 'running', sentAt: nowIso }] }),
  );
  await fs.writeFile(
    path.join(convDir, 'c-c.json'),
    JSON.stringify({ id: 'c-c', acpSessionId: 'sid-c', updatedAt: nowIso, turns: [{ id: 't1', state: 'running', sentAt: nowIso }] }),
  );

  // Annotation 1 assigned explicitly to Session B; Annotation 2 is untargeted broadcast (targetConversationId: null).
  await fs.writeFile(
    path.join(annDir, 'state.json'),
    JSON.stringify([
      {
        annotationId: 'note-for-b',
        version: 2,
        status: 'open',
        handoff: { requestedAt: nowIso, requestedBy: 'browser:local', targetConversationId: 'c-b', epoch: 2 },
        anchor: { kind: 'table', path: 'results/metrics.csv', entities: ['KRAS'] },
        messages: [{ id: 'a'.repeat(64), author: 'browser:local', at: nowIso, draft: { text: 'Confirm KRAS threshold.' } }],
        reads: [],
      },
      {
        annotationId: 'note-broadcast',
        version: 1,
        status: 'open',
        handoff: { requestedAt: nowIso, requestedBy: 'browser:local', targetConversationId: null },
        anchor: { kind: 'document', path: projectNotesPath, lines: [1, 2] },
        messages: [{ id: 'b'.repeat(64), author: 'browser:local', at: nowIso, draft: { text: 'General FYI.' } }],
        reads: [],
      },
    ]),
  );

  // 1. Session C (clean) gets ZERO stop reminders — completely insulated from c-hist, c-a conflict, note-for-b, and note-broadcast!
  const resC1 = await evaluateStopCheck(root, { session_id: 'sid-c', stop_hook_active: false });
  assert.deepEqual(resC1, {});
  const resC2 = await evaluateStopCheck(root, { runningConvId: 'c-c', session_id: 'hook-c', stop_hook_active: false });
  assert.deepEqual(resC2, {});

  // 2. Session A gets a SINGLE reminder ONLY for Session A's conflict (NOT Session B's annotation or c-hist!).
  const resA1 = await evaluateStopCheck(root, { session_id: 'sid-a', stop_hook_active: false });
  assert.equal(resA1.decision, 'block');
  assert.match(resA1.reason, /conflict/i);
  assert.match(resA1.reason, /c-a/);
  assert.match(resA1.reason, /delta/);
  assert.doesNotMatch(resA1.reason, /note-for-b/);
  assert.doesNotMatch(resA1.reason, /note-broadcast/);
  assert.doesNotMatch(resA1.reason, /c-hist/);

  // Repeated stop-check for Session A with same session_id is unconditionally silent (one-shot, never loops).
  const resA2 = await evaluateStopCheck(root, { session_id: 'sid-a', stop_hook_active: false });
  assert.deepEqual(resA2, {});

  // 3. Session B gets a SINGLE reminder ONLY for note-for-b (NOT Session A's conflict!).
  const resB1 = await evaluateStopCheck(root, { session_id: 'sid-b', stop_hook_active: false });
  assert.equal(resB1.decision, 'block');
  assert.match(resB1.reason, /note-for-b/);
  assert.match(resB1.reason, /handoffEpoch: 2/);
  assert.doesNotMatch(resB1.reason, /conflict/i);
  assert.doesNotMatch(resB1.reason, /c-a/);
  assert.doesNotMatch(resB1.reason, /note-broadcast/);

  // Once Session B replies, a fresh check for Session B returns ZERO reminders!
  await fs.writeFile(
    path.join(annDir, 'state.json'),
    JSON.stringify([
      {
        annotationId: 'note-for-b',
        version: 3,
        status: 'open',
        handoff: { requestedAt: nowIso, requestedBy: 'browser:local', targetConversationId: 'c-b', epoch: 2 },
        anchor: { kind: 'table', path: 'results/metrics.csv', entities: ['KRAS'] },
        messages: [
          { id: 'a'.repeat(64), author: 'browser:local', at: nowIso, draft: { text: 'Confirm KRAS threshold.' } },
          { id: 'c'.repeat(64), author: 'agent:b', at: nowIso, replyTo: 'a'.repeat(64), draft: { text: 'Confirmed KRAS=1.25.' } },
        ],
        reads: [],
      },
    ]),
  );
  const resBAfterReply = await evaluateStopCheck(root, { runningConvId: 'c-b', session_id: 'sid-b-after', stop_hook_active: false });
  assert.deepEqual(resBAfterReply, {});

  // 4. Omitted/empty runningConvId with ambiguous multiple running conversations falls back gracefully without crashing.
  const resAmbiguous = await evaluateStopCheck(root, {});
  assert.deepEqual(resAmbiguous, {});

  // 5. Omitted session_id with explicit runningConvId stays strictly one-shot (never loops).
  const resNoSid1 = await evaluateStopCheck(root, { runningConvId: 'c-a' });
  assert.equal(resNoSid1.decision, 'block');
  const resNoSid2 = await evaluateStopCheck(root, { runningConvId: 'c-a' });
  assert.deepEqual(resNoSid2, {});

  // 6. Conflict held ONLY in an unsaved Documents buffer (disk still clean) is detected by evaluateStopCheck without touching disk!
  const docs = new Documents(root);
  const opened = await docs.open(projectNotesPath, 'browser:local');
  const dirtyBuf = await docs.edit(
    opened.id,
    opened.version,
    [{
      from: opened.content.length,
      to: opened.content.length,
      insert: '\n## Session D\n<!-- rho:session c-d -->\n### Key results\n- Draft TP53 mismatch [check gene=TP53, delta=0.500] in [results/metrics.csv](results/metrics.csv).\n',
    }],
    'draft-d',
    'agent:d',
    { changeId: 'draft-d-1', expectedRevision: opened.revision },
  );
  assert.equal(dirtyBuf.dirty, true);
  const diskBeforeStop = await fs.readFile(path.join(root, projectNotesPath), 'utf8');
  assert.ok(!diskBeforeStop.includes('c-d'), 'Session D draft must remain in buffer only');

  const resD = await evaluateStopCheck(root, { runningConvId: 'c-d', session_id: 'sid-d' });
  assert.equal(resD.decision, 'block');
  assert.match(resD.reason, /conflict/i);
  assert.match(resD.reason, /c-d/);
  assert.equal(await fs.readFile(path.join(root, projectNotesPath), 'utf8'), diskBeforeStop, 'evaluateStopCheck must never flush dirty buffer to disk');
});

test('evaluateStopCheck handles empty project with no conversations gracefully without crashing', async (t) => {
  const emptyDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp12-empty-')));
  t.after(() => fs.rm(emptyDir, { recursive: true, force: true }));
  const res = await evaluateStopCheck(emptyDir, {});
  assert.deepEqual(res, {});
});
