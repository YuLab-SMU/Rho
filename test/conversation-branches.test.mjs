import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { standIn } from './support/stand-in.mjs';

const fakeClaude = log => [
  '#!/usr/bin/env node',
  "import fs from 'node:fs';",
  "const args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];",
  "const session = args.includes('--resume') ? at('--resume') : at('--session-id');",
  "let text = ''; process.stdin.on('data', d => text += d);",
  "process.stdin.on('end', () => {",
  "  fs.appendFileSync(" + JSON.stringify(log) + ", JSON.stringify({ resume: args.includes('--resume'), session, text }) + '\\n');",
  "  const out = record => process.stdout.write(JSON.stringify({ session_id: session, ...record }) + '\\n');",
  "  out({ type: 'system', subtype: 'init', model: 'fake-model' });",
  "  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'echo: ' + text }] } });",
  "  out({ type: 'result', subtype: 'success', is_error: false, result: 'echo: ' + text, num_turns: 1, duration_ms: 2 });",
  '});',
  ''
].join('\n');
async function fixture(root) {
  const stateDir = path.join(root, '.service'), log = path.join(root, 'agent.jsonl');
  await fs.mkdir(path.join(root, 'work'), { recursive: true });
  const claude = await standIn(path.join(root, 'claude-stub.mjs'), fakeClaude(log), { exe: true });
  const service = await new RhoService({ root, stateDir, rscript: 'Rscript', claude, agentBackend: 'claude-cli' }).start();
  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await operator.call('project.open', { path: 'work' });
  const person = new BrowserClient({ url: service.url });
  const starts = async () => (await fs.readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const settled = async (conversationId, count) => {
    let previous = -1, unchangedAt = 0;
    for (let i = 0; i < 400; i++) {
      const read = await person.call('conversation.read', { projectId: project.id, conversationId });
      if (read.turns.length === count && read.turns.at(-1).state !== 'running') {
        if (read.conversation.version !== previous) { previous = read.conversation.version; unchangedAt = Date.now(); }
        if (Date.now() - unchangedAt >= 300) return read;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('message did not settle');
  };
  return { service, operator, project, person, starts, settled };
}

test('recursive conversations freeze context, synchronize explicitly and return reviewed results to the parent', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-branches-'));
  const f = await fixture(root);
  try {
    const { project, person } = f;
    const rootStarted = await person.call('conversation.start', { projectId: project.id, changeId: 'root-start', text: 'Root goal: reproduce the phosphate study and keep scientific conclusions provisional.' });
    const rootId = rootStarted.conversation.conversationId;
    const rootRead = await f.settled(rootId, 1);
    const beforeReadCount = (await f.starts()).length;
    const rootBranches = await person.call('conversation.branch.read', { projectId: project.id, conversationId: rootId });
    assert.equal((await f.starts()).length, beforeReadCount, 'branch reads start no Agent');
    assert.deepEqual(rootBranches.anchors.map(x => x.turnId), ['t1']);
    assert.match(rootBranches.preview.context, /Root goal: reproduce the phosphate study/);

    const firstBranchInput = { projectId: project.id, changeId: 'branch-child', text: 'Independently audit cohort eligibility and denominator definitions.', branch: { conversationId: rootId, turnId: 't1', expectedVersion: rootRead.conversation.version } };
    const childStarted = await person.call('conversation.start', firstBranchInput), childId = childStarted.conversation.conversationId;
    await f.settled(childId, 1);
    assert.equal((await person.call('conversation.start', firstBranchInput)).conversation.conversationId, childId, 'same request identity returns the same branch');
    let calls = await f.starts();
    assert.equal(calls.filter(x => x.session === childStarted.conversation.sessionId).length, 1, 'retry does not start another Agent');
    assert.notEqual(childStarted.conversation.sessionId, rootRead.conversation.sessionId, 'child owns a separate native session');
    assert.match(calls.find(x => x.session === childStarted.conversation.sessionId).text, /Independent research branch/);
    assert.match(calls.find(x => x.session === childStarted.conversation.sessionId).text, /Root goal: reproduce the phosphate study/);
    assert.ok((await fs.stat(path.join(project.root, 'research', 'branches', childId))).isDirectory());

    const childRead = await person.call('conversation.read', { projectId: project.id, conversationId: childId });
    const childTree = await person.call('conversation.branch.read', { projectId: project.id, conversationId: childId });
    assert.equal(childTree.branch.depth, 1); assert.equal(childTree.branch.rootId, rootId); assert.equal(childTree.parent.conversationId, rootId);
    const grandchildStart = await person.call('conversation.start', { projectId: project.id, changeId: 'branch-grandchild', text: 'Check the primary analysis model independently.', branch: { conversationId: childId, turnId: 't1', expectedVersion: childRead.conversation.version } });
    await f.settled(grandchildStart.conversation.conversationId, 1);
    const grandchildTree = await person.call('conversation.branch.read', { projectId: project.id, conversationId: grandchildStart.conversation.conversationId });
    assert.equal(grandchildTree.branch.depth, 2); assert.equal(grandchildTree.branch.rootId, rootId);
    calls = await f.starts();
    const grandchildPrompt = calls.find(x => x.session === grandchildStart.conversation.sessionId).text;
    assert.match(grandchildPrompt, /Independently audit cohort eligibility/);
    assert.match(grandchildPrompt, /Check the primary analysis model independently/);

    await person.call('conversation.send', { projectId: project.id, conversationId: rootId, changeId: 'root-update', text: 'Root update: use the locked 12-hour landmark cohort definition.' });
    const rootAfterUpdate = await f.settled(rootId, 2);
    let childBranch = await person.call('conversation.branch.read', { projectId: project.id, conversationId: childId });
    assert.equal(childBranch.parentUpdated, true);
    const firstHash = childBranch.branch.snapshots[0].hash;
    await person.call('conversation.branch.sync', { projectId: project.id, conversationId: childId, changeId: 'child-sync', expectedVersion: childBranch.conversation.version, parentVersion: childBranch.parent.version, turnId: 't2' });
    childBranch = await person.call('conversation.branch.read', { projectId: project.id, conversationId: childId });
    assert.equal(childBranch.branch.snapshots.length, 2); assert.notEqual(childBranch.branch.snapshots[1].hash, firstHash);
    assert.equal(childBranch.parentUpdated, false);
    await person.call('conversation.send', { projectId: project.id, conversationId: childId, changeId: 'child-follow-up', text: 'Run the cohort check and record its denominator.' });
    const childAfterUpdate = await f.settled(childId, 2);
    const childTurns = await person.call('conversation.read', { projectId: project.id, conversationId: childId });
    assert.equal(childTurns.turns[0].branchContext.snapshotHash, firstHash, 'old turns retain their original context');
    assert.equal(childTurns.turns[1].branchContext.snapshotHash, childBranch.branch.snapshots[1].hash, 'future turns use the explicit synchronized snapshot');
    calls = await f.starts();
    assert.match(calls.find(x => x.session === childStarted.conversation.sessionId && x.resume).text, /Root update: use the locked 12-hour landmark cohort definition/);

    const resultFile = path.join(project.root, 'research', 'branches', childId, 'denominator.csv');
    await fs.writeFile(resultFile, 'cohort,n\nlandmark,120\n', 'utf8');
    const handoffInput = { projectId: project.id, conversationId: childId, changeId: 'result-handoff-first', expectedVersion: childAfterUpdate.conversation.version, turnId: 't2', summary: 'The child reproduced the locked landmark denominator; see the recorded CSV and analysis notes.', paths: ['research/branches/' + childId + '/denominator.csv'] };
    const firstHandoff = await person.call('conversation.handoff.submit', handoffInput);
    const repeatedHandoff = await person.call('conversation.handoff.submit', handoffInput);
    assert.equal(repeatedHandoff.handoff.id, firstHandoff.handoff.id, 'handoff retry returns its original record');
    assert.equal(firstHandoff.handoff.freshness, 'current');
    const parentInbox = await person.call('conversation.branch.read', { projectId: project.id, conversationId: rootId });
    assert.equal(parentInbox.incoming.length, 1); assert.equal(parentInbox.incoming[0].status, 'pending');
    const noAutoStartCount = (await f.starts()).length;
    await person.call('conversation.handoff.review', { projectId: project.id, conversationId: rootId, handoffId: firstHandoff.handoff.id, changeId: 'review-needs-work', expectedVersion: parentInbox.conversation.version, decision: 'needs-changes', note: 'Include the exact eligibility exclusions and rerun the denominator check.' });
    assert.equal((await f.starts()).length, noAutoStartCount, 'handoff review does not launch the parent Agent');
    await person.call('conversation.send', { projectId: project.id, conversationId: rootId, changeId: 'parent-after-needs-work', text: 'Continue the root study review.' });
    await f.settled(rootId, 3);
    let parentTurns = await person.call('conversation.read', { projectId: project.id, conversationId: rootId });
    assert.ok(parentTurns.turns[2].branchContext.excludedHandoffs.includes(firstHandoff.handoff.id));
    assert.doesNotMatch((await f.starts()).at(-1).text, /The child reproduced the locked landmark denominator/);

    const secondHandoff = await person.call('conversation.handoff.submit', { ...handoffInput, changeId: 'result-handoff-current', expectedVersion: childAfterUpdate.conversation.version, summary: 'Updated result: the locked landmark cohort denominator was independently reproduced; the CSV hash identifies the reviewed output.' });
    const currentInbox = await person.call('conversation.branch.read', { projectId: project.id, conversationId: rootId });
    await person.call('conversation.handoff.review', { projectId: project.id, conversationId: rootId, handoffId: secondHandoff.handoff.id, changeId: 'review-accept-current', expectedVersion: currentInbox.conversation.version, decision: 'accepted', note: 'Accepted for the next analysis step; scientific interpretation remains provisional.' });
    await person.call('conversation.send', { projectId: project.id, conversationId: rootId, changeId: 'parent-uses-result', text: 'Use the accepted child result and state its evidence limits.' });
    await f.settled(rootId, 4);
    parentTurns = await person.call('conversation.read', { projectId: project.id, conversationId: rootId });
    assert.ok(parentTurns.turns[3].branchContext.acceptedHandoffs.includes(secondHandoff.handoff.id));
    assert.match((await f.starts()).at(-1).text, /Updated result: the locked landmark cohort denominator was independently reproduced/);

    await fs.writeFile(resultFile, 'cohort,n\nlandmark,121\n', 'utf8');
    const staleInbox = await person.call('conversation.branch.read', { projectId: project.id, conversationId: rootId });
    assert.equal(staleInbox.incoming.find(h => h.id === secondHandoff.handoff.id).freshness, 'stale');
    await person.call('conversation.send', { projectId: project.id, conversationId: rootId, changeId: 'parent-after-file-change', text: 'Continue after a source file changes.' });
    await f.settled(rootId, 5);
    const finalParent = await person.call('conversation.read', { projectId: project.id, conversationId: rootId });
    assert.ok(finalParent.turns[4].branchContext.excludedHandoffs.includes(secondHandoff.handoff.id));
    assert.doesNotMatch((await f.starts()).at(-1).text, /Updated result: the locked landmark cohort denominator was independently reproduced/);
    assert.equal(grandchildTree.children.length, 0);
  } finally {
    await f.service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
