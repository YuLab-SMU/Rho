import { metadataFixture } from './support/records.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { RhoService } from '../dist/server.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { BrowserClient } from '../dist/browser.js';
import { projectNotesPath } from '../dist/project-notes.js';
import { CheckedClient } from './checked-client.mjs';

const base = '# Project notes\r\n\r\n## June 🌿\r\n- Dates?\r\n- Limits?\r\n- Publish?\r\n- Publish?\r\n';
const sha = data => createHash('sha256').update(data).digest('hex');
const kind = expected => error => error.error?.kind === expected;
const pair = (line, text) => ({ line, text });

async function experiment(t, config = {}) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-branches-')));
  const root = path.join(tmp, 'projects'), folder = path.join(root, 'report'), file = path.join(folder, projectNotesPath);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(file, base);
  let service;
  t.after(async () => {
    await service?.close({ stopSessions: true });
    await fs.rm(tmp, { recursive: true, force: true });
  });
  const connect = async () => {
    await service?.close({ stopSessions: true });
    service = await new RhoService({ root, stateDir: path.join(tmp, 'service'), coreBinary: '/missing',
      example: false, port: 0, ...config }).start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    const { id: projectId } = await admin.call('project.open', { path: 'report' });
    const agent = async (role, grants = ['document.open', 'notes.propose', 'notes.branches', 'resource.read'], filter) => {
      const conn = await service.agentConnection(projectId, role, path.join(tmp, role + '.json'), grants, filter);
      const client = new CheckedClient(conn);
      return (method, input = {}) => client.call(method, input);
    };
    const person = new BrowserClient({ url: service.url });
    const call = (method, input) => person.call(method, { projectId, ...input });
    const count = await agent('count'), mean = await agent('mean');
    const read = () => call('document.open', { path: projectNotesPath });
    const doc = await read();
    const proposal = (changeId, changes, d = doc) => ({ changeId, changes, expectedVersion: d.version, expectedRevision: d.revision, baseDigest: d.diskDigest });
    const review = () => call('notes.branches');
    const decide = (preview, options = {}) => call('notes.merge', { preview, changeId: 'review', reason: 'Check the dates', ...options });
    const edit = async (target, insert, save = true) => {
      const d = await read(), from = d.content.indexOf(target);
      assert.ok(from >= 0);
      const e = await call('document.edit', { documentId: d.id, changeId: 'edit-' + d.version, undoGroup: 'margin',
        expectedVersion: d.version, expectedRevision: d.revision, edits: [{ from, to: from + target.length, insert }] });
      if (!save) return e;
      return call('document.save', { documentId: d.id, expectedVersion: e.version, expectedRevision: e.revision,
        expectedDiskDigest: e.diskDigest, changeId: 'save-' + e.version });
    };
    return { count, mean, doc, proposal, call, decide, read, review, agent, edit, restart: connect,
      file, folder, store: metadataFixture(service.plugins.records.get(projectId), 'rho/notes-branches.json'), projectId, url: service.url, disk: () => fs.readFile(file, 'utf8') };
  };
  return connect();
}

async function submit(r, reverse = false) {
  const a = r.proposal('dates', [pair(4, '- 3 / 6 / 0'), pair(6, '- Describe')]);
  const b = r.proposal('limits', [pair(5, '- Missing dates'), pair(6, '- Defer')]);
  const writes = [() => r.count('notes.propose', a), () => r.mean('notes.propose', b)];
  const replies = await Promise.all((reverse ? writes.reverse() : writes).map(send => send()));
  assert.ok(replies.every(r => r.effect === 'proposal-only' && r.status === 'pending' && !r.decisionId));
  assert.notEqual(replies[0].author, replies[1].author);
  assert.equal(await r.disk(), base);
  assert.deepEqual(await r.read(), r.doc);
  return { a, b };
}

for (const reverse of [false, true]) test('parallel proposals survive a restart, preserve margins and require an explicit decision, reverse=' + reverse, async t => {
  const r = await experiment(t);
  const { a } = await submit(r, reverse);
  await r.edit('## June 🌿', '## June 🌿\r\n研究者补记');
  const next = await r.restart(), { review } = await next.count('notes.branches');
  assert.equal(review.baseDigest, sha(base));
  assert.deepEqual(review.lines.map(l => l.conflict), [false, false, true]);
  await assert.rejects(next.decide(review.preview), kind('conflict'));
  await assert.rejects(next.decide(review.preview, { choices: [{ line: 6, branchId: 'other' }] }), kind('invalid'));
  await assert.rejects(next.decide(review.preview, { choices: [pair(6, 'a'), pair(6, 'b')] }), kind('invalid'));
  const choices = [pair(6, '- 附注 🌿')];
  const before = await next.disk(), result = await next.decide(review.preview, { choices });
  const expected = before.replace('Dates?', '3 / 6 / 0').replace('Limits?', 'Missing dates').replace('Publish?', '附注 🌿');
  assert.equal(result.status, 'saved');
  assert.equal(result.beforeDigest, sha(before));
  assert.equal(result.afterDigest, sha(expected));
  assert.equal(await next.disk(), expected);
  const cold = await next.restart(), { history, review: pending } = await cold.review();
  assert.equal(pending, null);
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].decision, result);
  assert.equal(history[0].branches.length, 2);
  const change = await cold.call('document.change.read', { documentId: cold.doc.id, targetChangeId: result.editId });
  assert.equal(change.before.content, before);
  assert.equal(change.after.content, expected);
  assert.equal(change.change.author, result.author);
  const retry = await cold.count('notes.propose', a);
  assert.equal(retry.status, 'decided');
  assert.equal(retry.decisionId, result.changeId);
  await assert.rejects(cold.mean('notes.propose', a), kind('conflict'));
  await assert.rejects(cold.count('notes.propose', { ...a, changes: [pair(4, 'different')] }), kind('conflict'));
  await assert.rejects(cold.decide(review.preview, { choices, reason: 'changed' }), kind('conflict'));
  const undone = await cold.call('document.undoOwn', { documentId: cold.doc.id, expectedVersion: cold.doc.version,
    expectedRevision: cold.doc.revision, changeId: 'undo-review' });
  assert.equal(undone.content, before);
  assert.deepEqual(await cold.decide(review.preview, { choices }), result);
  assert.equal((await cold.read()).content, before);
});

test('same proposals coalesce, divergent lines keep their own decisions and retries cannot reopen them', async t => {
  const r = await experiment(t);
  const agreed = pair(4, '- 同意');
  await r.count('notes.propose', r.proposal('a', [agreed, pair(6, '- Yes')]));
  const first = await r.review();
  await r.mean('notes.propose', r.proposal('b', [agreed, pair(6, '- No')]));
  await assert.rejects(r.decide(first.review.preview), kind('stale'));
  const { review } = await r.review();
  assert.deepEqual(review.lines.map(l => l.conflict), [false, true]);
  const options = { choices: [{ line: 6, branchId: 'b' }] };
  const [one, two] = await Promise.all([r.decide(review.preview, options), r.decide(review.preview, options)]);
  assert.deepEqual(one, two);
  assert.deepEqual(one.results.map(r => r.branchIds), [['a', 'b'], ['b']]);
  assert.equal(await r.disk(), base.replace('Dates?', '同意').replace('Publish?', 'No'));
  assert.equal((await r.review()).history.length, 1);
});

test('a reviewer can keep a later disk edit, with no automatic overwrite or no-op document edit', async t => {
  const r = await experiment(t);
  await r.count('notes.propose', r.proposal('a', [pair(6, '- Yes')]));
  const { review } = await r.review();
  const disk = base.replace('Publish?', 'Decision pending');
  await fs.writeFile(r.file, disk);
  await assert.rejects(r.decide(review.preview), kind('stale'));
  const latest = (await r.review()).review;
  assert.equal(latest.lines[0].conflict, true);
  assert.equal(latest.lines[0].current, '- Decision pending');
  await assert.rejects(r.decide(latest.preview), kind('conflict'));
  const decision = await r.decide(latest.preview, { choices: [{ line: 6, current: true }] });
  assert.equal(decision.status, 'unchanged');
  assert.equal(decision.editId, null);
  assert.equal((await r.read()).version, latest.version);
  assert.equal(await r.disk(), disk);
});

test('a shared draft and edits across lines block a merge, while a declined round keeps the original', async t => {
  const r = await experiment(t);
  await r.count('notes.propose', r.proposal('a', [pair(4, '- Yes')]));
  const draft = await r.edit('Dates?', 'Recount', false);
  const { review } = await r.review();
  assert.ok(review.dirty);
  await assert.rejects(r.decide(review.preview, { choices: [{ line: 4, branchId: 'a' }] }), kind('condition'));
  assert.equal(await r.disk(), base);
  assert.equal((await r.read()).content, draft.content);
  await r.edit('Recount\r\n- Limits?', 'Revised');
  const changed = (await r.review()).review;
  assert.ok(changed.blocked);
  await assert.rejects(r.decide(changed.preview), kind('conflict'));
  const saved = await r.disk();
  assert.equal((await r.decide(changed.preview, { dismiss: true })).status, 'dismissed');
  assert.equal(await r.disk(), saved);
  assert.equal((await r.review()).history[0].branches[0].changes[0].text, '- Yes');
});

test('a narrow author cannot decide or cite inaccessible versions, and an append grant remains narrow', async t => {
  const r = await experiment(t);
  const writer = await r.agent('writer', ['notes.propose']), restricted = await r.agent('limited', ['notes.propose'], ['files']);
  const appender = await r.agent('appender', ['notes.append']);
  const bytes = 'Day,Ozone\n7,29\n';
  await fs.writeFile(path.join(r.folder, 'daily.csv'), bytes);
  const { id, version } = await r.call('resource.capture', { path: 'daily.csv', expectedDigest: sha(bytes) });
  const offer = { ...r.proposal('dates', [pair(4, '- Day 7')]), sources: [{ id, version }] };
  await assert.rejects(writer('notes.propose', offer), kind('unauthorized'));
  await assert.rejects(restricted('notes.propose', offer), kind('unauthorized'));
  await assert.rejects(appender('notes.propose', offer), kind('unauthorized'));
  await assert.rejects(r.count('notes.propose', { ...offer, sources: [{ id, version: sha('other') }] }), kind('stale'));
  await assert.rejects(r.count('notes.propose', { ...offer, author: 'another' }));
  assert.deepEqual(await r.review(), { review: null, history: [] });
  const proposal = await r.count('notes.propose', offer);
  assert.deepEqual(proposal.sources, [{ id, version }]);
  const { review } = await r.review();
  await assert.rejects(r.count('notes.merge', { changeId: 'take', reason: 'me', preview: review.preview }), kind('unauthorized'));
  const reviewer = await r.agent('explicit', ['notes.branches', 'notes.merge']);
  const decision = await reviewer('notes.merge', { changeId: 'take', reason: 'Source checked', preview: review.preview });
  assert.equal(decision.label, 'explicit');
  assert.equal(decision.status, 'saved');
  assert.equal(await r.disk(), base.replace('Dates?', 'Day 7'));
});

test('the same base can receive late proposals after a margin, other bases and malformed replacements fail', async t => {
  const r = await experiment(t);
  const a = r.proposal('a', [pair(4, '- Dates verified')]);
  for (const changes of [[pair(2, 'blank')], [pair(50, 'missing')], [pair(5, 'bad\nline')], [pair(4, 'x'), pair(4, 'y')], [pair(4, '- Dates?')]])
    await assert.rejects(r.count('notes.propose', { ...a, changes }), kind('invalid'));
  await assert.rejects(r.count('notes.propose', { ...a, baseDigest: sha('bad') }), kind('condition'));
  await r.count('notes.propose', a);
  const changed = await r.edit('## June 🌿', '## June 🌿\r\nNew margin');
  await assert.rejects(r.mean('notes.propose', r.proposal('b', [pair(6, 'Limits')], changed)), kind('conflict'));
  await r.mean('notes.propose', r.proposal('b', [pair(5, '- Limits verified')]));
  const { review } = await r.review();
  assert.equal(review.branches[1].changes[0].before, '- Limits?');
  assert.equal((await r.decide(review.preview)).status, 'saved');
  assert.equal(await r.disk(), changed.content.replace('Dates?', 'Dates verified').replace('Limits?', 'Limits verified'));
});

test('capacity refuses additional proposals and leaves room to close a review', async t => {
  const r = await experiment(t, { noteBranches: { maxBranches: 1, maxBytes: 10240 } });
  await assert.rejects(r.count('notes.propose', r.proposal('large', [pair(4, 'x'.repeat(4000))])), kind('limit'));
  const a = r.proposal('small', [pair(4, '- Checked')]);
  const accepted = await r.count('notes.propose', a);
  await assert.rejects(r.mean('notes.propose', r.proposal('b', [pair(5, '- Noted')])), kind('limit'));
  assert.deepEqual(await r.count('notes.propose', a), accepted);
  const { review } = await r.review();
  assert.equal(review.branches.length, 1);
  assert.equal((await r.decide(review.preview, { dismiss: true })).status, 'dismissed');
  assert.equal(await r.disk(), base);
});

for (const retry of [false, true]) test('an interrupted receipt never re-executes after eviction, confirmed retry=' + retry, async t => {
  const r = await experiment(t, { documents: { maxHistoryEntries: 1, maxReceipts: 2 } });
  await r.count('notes.propose', r.proposal('a', [pair(4, '- Checked')]));
  const { review } = await r.review();
  const decided = await r.decide(review.preview);
  // Reproduce a service exit after saving the document but before recording the save receipt.
  const pending = r.store.read();
  pending.history[0].decision.status = 'unknown';
  await r.store.write(pending);
  const cold = await r.restart();
  assert.deepEqual((await cold.review()).history[0].decision, decided);
  if (retry) assert.deepEqual(await cold.decide(review.preview), decided);
  await cold.edit('Checked', 'Later work');
  const disk = await cold.disk();
  assert.equal((await cold.decide(review.preview)).status, retry ? 'saved' : 'unknown');
  assert.equal(await cold.disk(), disk);
  assert.equal((await cold.review()).review, null);
});

test('a missing disk file cannot turn a buffer edit into a confirmed save', async t => {
  const r = await experiment(t);
  const a = r.proposal('a', [pair(4, '- Resolved')]);
  await r.count('notes.propose', a);
  const { review } = await r.review();
  await fs.unlink(r.file);
  const d = await r.decide(review.preview);
  assert.equal(d.status, 'applied');
  const unsaved = await r.read();
  assert.equal(unsaved.dirty, true);
  assert.equal(unsaved.content, base.replace('Dates?', 'Resolved'));
  await assert.rejects(r.disk(), e => e.code === 'ENOENT');
  assert.deepEqual(await r.decide(review.preview), d);
  assert.equal((await r.read()).version, unsaved.version);
});

test('the notes panel preserves a resolution on refresh and requires a new check before saving', async t => {
  const r = await experiment(t);
  await submit(r);
  const { browser } = await launchCaptureBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const open = async () => button('Review 2 branches · 1 conflict').click();
  const openNotesDrawer = async () => {
    await page.locator('.command-trigger').first().click();
    await page.locator('#command-project-notes').click();
  };
  await page.goto(r.url + '/#project=' + r.projectId + '&page=graph&panel=none');
  await openNotesDrawer();
  await open();
  await button('Close').click();
  assert.equal(await r.disk(), base);
  await open();
  await page.getByLabel('Reason for this decision').fill('日期缺失');
  const merge = button('Merge into notes');
  assert.ok(await merge.isDisabled());
  await page.locator('fieldset[data-conflict=true]').getByText('Write a resolution').click();
  const field = page.getByLabel('Resolution for line 6');
  await field.fill('- 仅报告观测日');
  assert.ok(await merge.isEnabled());
  await r.edit('## June 🌿', '## June 🌿\r\nAuthor note');
  await button('Reload comparison').waitFor();
  assert.ok(await merge.isDisabled());
  await button('Reload comparison').click();
  const check = page.getByLabel('I checked my choices against the updated comparison');
  await check.waitFor();
  assert.ok(await merge.isDisabled());
  assert.equal(await field.inputValue(), '- 仅报告观测日');
  assert.equal(await page.getByLabel('Reason for this decision').inputValue(), '日期缺失');
  await check.click();
  await merge.click();
  await page.locator('.branch-record').waitFor();
  await button('Close').click();
  await button('Decision history (1)').click();
  await page.getByText('Original proposals and sources', { exact: true }).click();
  const originals = await page.locator('.branch-originals').innerText();
  assert.match(originals, /Describe/);
  assert.match(originals, /Defer/);
  assert.equal(await r.disk(), base.replace('## June 🌿', '## June 🌿\r\nAuthor note')
    .replace('Dates?', '3 / 6 / 0').replace('Limits?', 'Missing dates').replace('Publish?', '仅报告观测日'));
  assert.deepEqual(errors, []);
});
