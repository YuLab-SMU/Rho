import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { buildConnectSummary } from '../dist/connection-activity.js';
import { classifyManualWorkspace } from '../dist/workspace-kinds.js';
import { currentBuildStamp, checkServiceBuildFreshness } from '../dist/build-stamp.js';
import { serviceDigest } from '../scripts/build/service-digest.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = path.join(repoRoot, 'dist/cli.js');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

async function makeProjectFixture(root) {
  await fs.mkdir(path.join(root, 'data'), { recursive: true });
  await fs.mkdir(path.join(root, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(root, 'results'), { recursive: true });
  await fs.writeFile(path.join(root, 'data/samples.csv'), 'sample,condition\nWT1,WT\nKO1,KO\nKO2,KO\n');
  await fs.writeFile(path.join(root, 'scripts/pca.R'), 'plot(1:3, 1:3)\n');
  await fs.writeFile(path.join(root, 'results/pca_qc.png'), TINY_PNG);
}

test('rebuilding only an imported service module changes the build ID, a new timestamp does not', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-build-stamp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dist = path.join(root, 'dist');
  await fs.mkdir(path.join(dist, 'nested'), { recursive: true });
  await fs.mkdir(path.join(dist, 'web'));
  const emit = async builtAt => {
    const serviceSha256 = await serviceDigest(dist);
    await fs.writeFile(path.join(dist, 'build-info.json'), JSON.stringify({ builtAt, serviceSha256 }));
    return currentBuildStamp(root);
  };
  const mod = path.join(dist, 'nested', 'plugins.js');
  await fs.writeFile(mod, 'export const revision = 1;');
  const first = await emit(1);
  await fs.writeFile(path.join(dist, 'web', 'old-bundle.js'), 'unrelated');
  assert.equal((await emit(2)).buildId, first.buildId);
  await fs.writeFile(mod, 'export const revision = 2;');
  assert.notEqual((await emit(3)).buildId, first.buildId);
  assert.equal((await checkServiceBuildFreshness(root, first, null, root)).staleBuild, true);
});

test('P0-1: CLI --version --json and build freshness detect buildId and origin mismatches', async () => {
  const { stdout } = await execFileAsync(process.execPath, [cliPath, '--version', '--json'], { cwd: repoRoot });
  const parsed = JSON.parse(stdout);
  assert.equal(typeof parsed.version, 'string');
  assert.equal(typeof parsed.buildId, 'string');
  assert.equal(parsed.origin, 'source-checkout');
  assert.ok(parsed.gitCommit && /^[0-9a-f]{7,40}$/i.test(parsed.gitCommit));

  const stamp = await currentBuildStamp();
  assert.equal(stamp.origin, 'source-checkout');
  const fresh = await checkServiceBuildFreshness('/tmp/state-check', {
    version: stamp.version,
    buildId: stamp.buildId,
    origin: stamp.origin,
    gitCommit: stamp.gitCommit,
    packageRoot: stamp.packageRoot,
  });
  assert.equal(fresh.staleBuild, false);
  assert.equal(fresh.originMismatch, false);

  const mismatch = await checkServiceBuildFreshness('/tmp/state-check', {
    version: stamp.version,
    buildId: '0000000000000000',
    origin: 'desktop-app',
  });
  assert.equal(mismatch.staleBuild, true);
  assert.equal(mismatch.originMismatch, true);
});

test('P0-2..P1-3: external Agent presence, multi-Codex isolation, Agent-created workspace, sticky claim/expiry/reply, and idempotency', async t => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ext-collab-')));
  const stateDir = path.join(tmp, 'state');
  const projRoot = path.join(tmp, 'Mouse-KO-DGE');
  const projTwoRoot = path.join(tmp, 'Other-Project');
  await fs.mkdir(stateDir, { recursive: true });
  await makeProjectFixture(projRoot);
  await makeProjectFixture(projTwoRoot);

  const service = await new RhoService({
    root: tmp,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();
  t.after(async () => {
    await service.close();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const baseUrl = service.url;
  const client = new BrowserClient({ url: baseUrl });
  const runtime = await client.runtimeInfo();
  assert.equal(runtime.origin, 'source-checkout');
  assert.equal(runtime.staleBuild, false);

  const p1 = await client.call('project.open', { path: 'Mouse-KO-DGE' });
  const p2 = await client.call('project.open', { path: 'Other-Project' });
  const admin = new BrowserClient({ url: baseUrl, token: service.adminToken });

  async function issueGrant(projectId, label) {
    const granted = await admin.call('session.grant', { projectId, externalSessionId: label });
    const conn = JSON.parse(await fs.readFile(granted.connectionFile, 'utf8'));
    const snap = await client.call('observation.snapshot', { projectId });
    const agent = (snap.agents ?? []).find(a => a.label === label);
    return { token: conn.token, url: conn.url, principal: agent.principal, label };
  }

  const gCodexA = await issueGrant(p1.id, 'codex-pca');
  const gCodexB = await issueGrant(p1.id, 'codex-check');
  const gClaude = await issueGrant(p1.id, 'claude-code');
  const gOther = await issueGrant(p2.id, 'codex-other');

  const agentCall = async (grant, method, body, extraHeaders = {}) => {
    const res = await fetch(`${grant.url}/api/v2/${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${grant.token}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
    return res.json();
  };
  const agentPresence = async (grant, payload, clientHeader = 'codex/0.172.0') => {
    const res = await fetch(`${grant.url}/api/agent/presence`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${grant.token}`,
        ...(clientHeader ? { 'x-rho-client': clientHeader } : {}),
      },
      body: JSON.stringify({ projectId: p1.id, ...payload }),
    });
    return res.json();
  };

  // Connect Codex A and Codex B as two persistent MCP sessions.
  const connA = 'mcp-conn-a';
  const connB = 'mcp-conn-b';
  const pResA = await agentPresence(gCodexA, {
    connectionId: connA, transport: 'mcp-stdio', state: 'connected', pid: process.pid,
  });
  assert.equal(pResA.ok, true, JSON.stringify(pResA));
  await agentPresence(gCodexB, {
    connectionId: connB, transport: 'mcp-stdio', state: 'connected', pid: process.pid,
  });

  // Check multi-project activity endpoint: p1 is connected, p2 is idle/quiet.
  const actMap = await client.projectsActivity([p1.id, p2.id]);
  assert.equal(actMap.projects[p1.id]?.state, 'connected');
  assert.equal(actMap.projects[p1.id]?.connectedExternal, 2);
  assert.equal(actMap.projects[p2.id]?.state, null);

  // Verify two Codex instances remain distinct and stay honestly `connected`/`idle` even 30s after last call.
  const snapInit = await client.call('observation.snapshot', { projectId: p1.id });
  const sum30sLater = buildConnectSummary({
    now: Date.now() + 30_000,
    agents: snapInit.agents ?? [],
    activity: snapInit.activity?.entries ?? [],
    compositions: snapInit.compositions ?? [],
    annotations: snapInit.annotations ?? [],
  });
  const codexItems = sum30sLater.agents.filter(a => a.familyKey === 'codex');
  assert.equal(codexItems.length, 2, 'two Codex sessions must not merge');
  assert.ok(codexItems.every(a => a.online && a.transport === 'mcp-stdio'));

  // P0-3: Codex A captures CSV + PNG with infer:true, opens script, and creates titled Agent workspace.
  const docScript = await agentCall(gCodexA, 'document.open', { projectId: p1.id, path: 'scripts/pca.R' }, { 'x-rho-connection': connA, 'x-rho-transport': 'mcp-stdio' });
  assert.equal(docScript.ok, true);
  const resCsv = await agentCall(gCodexA, 'resource.capture', { projectId: p1.id, path: 'data/samples.csv', infer: true }, { 'x-rho-connection': connA, 'x-rho-transport': 'mcp-stdio' });
  assert.equal(resCsv.ok, true);
  assert.equal(resCsv.value.kind, 'table');
  const resPng = await agentCall(gCodexA, 'resource.capture', { projectId: p1.id, path: 'results/pca_qc.png', infer: true }, { 'x-rho-connection': connA, 'x-rho-transport': 'mcp-stdio' });
  assert.equal(resPng.ok, true);
  assert.equal(resPng.value.kind, 'media');

  const wsId = 'pca-sample-check';
  const createBody = {
    projectId: p1.id,
    compositionId: wsId,
    expectedVersion: 0,
    changeId: 'create-pca-ws-1',
    meta: { title: 'PCA 样本检查', purpose: 'Check overlapping KO1 and KO2 labels on PCA plot' },
    operations: [
      {
        op: 'replace',
        rootId: 'root',
        nodes: [
          { id: 'root', kind: 'group', children: ['pane-left', 'pane-right'], presentation: { mode: 'split', axis: 'horizontal', weights: [1.2, 1] } },
          { id: 'pane-left', kind: 'group', children: ['v-plot'], presentation: { mode: 'tabs' } },
          { id: 'pane-right', kind: 'group', children: ['v-samples', 'v-script'], presentation: { mode: 'tabs' } },
          { id: 'v-plot', kind: 'view', component: 'rho.media', version: '0.2.0', props: { title: 'pca_qc.png' }, bindings: { data: { id: resPng.value.id, version: resPng.value.version } } },
          { id: 'v-samples', kind: 'view', component: 'rho.table', version: '0.2.0', props: { title: 'samples.csv' }, bindings: { data: { id: resCsv.value.id, version: resCsv.value.version } } },
          { id: 'v-script', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'pca.R' }, bindings: { document: { kind: 'live-document', documentId: docScript.value.id } } },
        ],
      },
    ],
  };
  const wsCreated = await agentCall(gCodexA, 'composition.apply', createBody, { 'x-rho-connection': connA, 'x-rho-transport': 'mcp-stdio' });
  assert.equal(wsCreated.ok, true, JSON.stringify(wsCreated));
  assert.equal(wsCreated.value.title, 'PCA 样本检查');
  assert.equal(wsCreated.value.createdBy, gCodexA.principal);
  for (const id of ['v-plot', 'v-samples', 'v-script']) {
    assert.deepEqual(wsCreated.value.availability[id], { state: 'entry-installed', visibility: 'unobserved' });
  }

  // P1-3: Duplicate changeId replay returns idempotent receipt without duplicating views or advancing version.
  const wsReplay = await agentCall(gCodexA, 'composition.apply', createBody, { 'x-rho-connection': connA, 'x-rho-transport': 'mcp-stdio' });
  assert.equal(wsReplay.ok, true);
  assert.equal(wsReplay.value.version, wsCreated.value.version);

  // Multi-Agent collaboration: Claude Code collaborates in the same workspace; creator stays Codex A!
  const claudeEdit = await agentCall(gClaude, 'composition.apply', {
    projectId: p1.id,
    compositionId: wsId,
    expectedVersion: wsCreated.value.version,
    changeId: 'claude-collab-1',
    operations: [{ op: 'meta', purpose: 'Check overlapping KO1 and KO2 labels on PCA plot (co-reviewed)' }],
  });
  assert.equal(claudeEdit.ok, true);
  assert.equal(claudeEdit.value.createdBy, gCodexA.principal, 'creator remains immutable');
  assert.ok(claudeEdit.value.collaborators.some(c => c.principal === gCodexA.principal));
  assert.ok(claudeEdit.value.collaborators.some(c => c.principal === gClaude.principal));

  // Verify discovery scopeHint exposes callerPrincipal and the newly created workspace.
  const indexRes = await agentCall(gCodexA, 'capability.index', {
    projectId: p1.id,
    role: 'business',
    query: { after: 0, cursor: null, limit: 32, maxBytes: 16384 },
  });
  assert.equal(indexRes.ok, true, JSON.stringify(indexRes));
  assert.equal(indexRes.value.scopeHint.callerPrincipal, gCodexA.principal);
  assert.ok(indexRes.value.scopeHint.workspaces.some(w => w.compositionId === wsId && w.title === 'PCA 样本检查'));

  // Verify classifyManualWorkspace preserves distinct creator vs multiple collaborators.
  const snapWs = await client.call('observation.snapshot', { projectId: p1.id });
  const compSummary = snapWs.compositions.find(c => c.compositionId === wsId);
  const classified = classifyManualWorkspace(compSummary, snapWs, []);
  assert.equal(classified.ownership, 'agent');
  assert.equal(classified.title, 'PCA 样本检查');
  assert.equal(classified.creator?.principal, gCodexA.principal);
  assert.equal(classified.collaborators.length, 2);

  // P1-2: Sticky note full lifecycle (create -> handoff -> read -> claim with workspaceId -> expire -> reply with workspaceId -> duplicate reply idempotent).
  const note = await client.call('annotation.create', {
    projectId: p1.id,
    annotationId: 'note-pca-ko',
    expectedVersion: 0,
    changeId: 'note-create-1',
    kind: 'question',
    text: '这不是一个点吗？怎么两个标签？',
    anchor: {
      kind: 'media',
      resource: { id: resPng.value.id, version: resPng.value.version },
      path: 'results/pca_qc.png',
      region: { x: 0.14, y: 0.16, width: 0.16, height: 0.16 },
      label: 'KO1/KO2 cluster',
    },
  });
  const handed = await client.call('annotation.update', {
    projectId: p1.id,
    annotationId: note.annotationId,
    expectedVersion: note.version,
    changeId: 'note-handoff-1',
    handoff: {
      targetChannel: 'external-agent',
      targetLabel: 'Codex · codex-pca',
      targetPrincipal: gCodexA.principal,
      targetConversationId: null,
    },
  });
  const readByAgent = await agentCall(gCodexA, 'annotation.read', { projectId: p1.id, annotationId: note.annotationId });
  assert.equal(readByAgent.ok, true);
  assert.ok(readByAgent.value.reads.some(r => r.principal === gCodexA.principal));

  // Short-TTL claim that expires -> read() exposes claim: null AND expiredClaim with workspaceId.
  const shortClaim = await agentCall(gCodexA, 'annotation.update', {
    projectId: p1.id,
    annotationId: note.annotationId,
    expectedVersion: handed.version,
    changeId: 'note-claim-short',
    claim: { ttlMs: 1000, label: 'Codex · codex-pca', workspaceId: wsId },
  });
  assert.equal(shortClaim.ok, true);
  assert.equal(shortClaim.value.claim.workspaceId, wsId);
  assert.equal((await client.projectsActivity([p1.id])).projects[p1.id].workingExternal, 1);
  await new Promise(r => setTimeout(r, 1150));
  const afterExpiry = await client.call('annotation.read', { projectId: p1.id, annotationId: note.annotationId });
  assert.equal(afterExpiry.claim, null);
  assert.equal(afterExpiry.expiredClaim?.principal, gCodexA.principal);
  assert.equal(afterExpiry.expiredClaim?.workspaceId, wsId);

  // Agent replies with workspaceId; duplicate reply changeId does not create a second reply.
  const replyBody = {
    projectId: p1.id,
    annotationId: note.annotationId,
    expectedVersion: afterExpiry.version,
    changeId: 'note-reply-1',
    handoffEpoch: handed.handoff.epoch,
    replyTo: note.messages[0].id,
    intent: 'Explain overlapping KO1/KO2 PCA coordinates',
    workspaceId: wsId,
    text: 'They are two distinct samples (KO1 and KO2) with nearly identical PC1/PC2 coordinates.',
  };
  const replied = await agentCall(gCodexA, 'annotation.reply', replyBody);
  assert.equal(replied.ok, true);
  assert.equal(replied.value.messages.length, 2);
  assert.equal(replied.value.messages[1].workspaceId, wsId);
  assert.equal(replied.value.claim, null);
  const replayedReply = await agentCall(gCodexA, 'annotation.reply', replyBody);
  assert.equal(replayedReply.ok, true);
  assert.equal(replayedReply.value.messages.length, 2);

  const beforeRead = (await client.call('agent.sessions.list', { projectId: p1.id })).sessions.find(s => s.sessionId === gCodexA.principal);
  const probe = await agentCall(gCodexA, 'composition.read', { projectId: p1.id, compositionId: wsId }, { 'x-rho-connection': connA });
  assert.ok(probe.ok);
  const afterRead = (await client.call('agent.sessions.list', { projectId: p1.id })).sessions.find(s => s.sessionId === gCodexA.principal);
  assert.equal(afterRead.state, 'completed');
  assert.equal(afterRead.lastAt, beforeRead.lastAt);
  assert.equal(afterRead.sourceCursor, beforeRead.sourceCursor);
  assert.equal((await client.projectsActivity([p1.id])).projects[p1.id].workingExternal, 0);

  // Explicit MCP disconnect transitions Codex A to `disconnected` while Codex B stays online (`connected`).
  await agentPresence(gCodexA, { connectionId: connA, transport: 'mcp-stdio', state: 'disconnected' });
  const snapAfterDisc = await client.call('observation.snapshot', { projectId: p1.id });
  const sumDisc = buildConnectSummary({
    now: Date.now(),
    agents: snapAfterDisc.agents ?? [],
    activity: snapAfterDisc.activity?.entries ?? [],
    compositions: snapAfterDisc.compositions ?? [],
    annotations: snapAfterDisc.annotations ?? [],
  });
  const aEntry = sumDisc.agents.find(a => a.principals.includes(gCodexA.principal));
  const bEntry = sumDisc.agents.find(a => a.principals.includes(gCodexB.principal));
  assert.equal(aEntry?.state, 'disconnected');
  assert.equal(bEntry?.online, true);

  // No cross-project bleed into p2.
  const snapP2 = await client.call('observation.snapshot', { projectId: p2.id });
  assert.equal(snapP2.compositions.some(c => c.compositionId === wsId), false);
  assert.equal(snapP2.agents.some(a => a.principal === gCodexA.principal), false);
  assert.ok(snapP2.agents.some(a => a.principal === gOther.principal));

  await t.test('Studio counts connections separately, retains collaborators and clears a closed activity link', async t => {
    let launched;
    try { launched = await launchCaptureBrowser('auto'); }
    catch { return t.skip('No local Chromium/Chrome binary available'); }
    const { browser } = launched;
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1470, height: 880 }, locale: 'en-US', reducedMotion: 'reduce' });
    const join = (connectionId, state) => agentPresence(gCodexA, { connectionId, transport: 'mcp-stdio', state });
    const second = 'mcp-second-window';
    await join(connA, 'connected');
    await join(second, 'connected');
    assert.equal((await client.projectsActivity([p1.id])).projects[p1.id].connectedExternal, 2);
    const touch = await agentCall(gCodexB, 'composition.apply', {
      projectId: p1.id, compositionId: wsId, expectedVersion: claudeEdit.value.version,
      changeId: 'second-review', operations: [{ op: 'meta', purpose: 'Review sample labels' }],
    }, { 'x-rho-connection': connB });
    assert.equal(touch.ok, true);
    await page.goto(`${baseUrl}/#project=${p1.id}&page=studio&panel=none&workspace=${wsId}`);
    const side = page.getByRole('region', { name: 'Workspaces' });
    const children = side.getByRole('group', { name: 'Agents' }).getByRole('button');
    const bar = page.locator('.studio-agents-bar');
    const shared = bar.getByText('2 MCP connections', { exact: true });
    await expect(shared).toBeVisible();
    await shared.click();
    await expect(page.locator('.studio-connection-list code')).toHaveText([connA, second]);
    const popup = page.locator('.studio-agent-pop');
    await page.setViewportSize({ width: 1260, height: 460 });
    await expect.poll(() => popup.evaluate(el => {
      const bottom = el.getBoundingClientRect().bottom;
      const actions = el.querySelector('.studio-agent-pop-actions').getBoundingClientRect();
      return bottom <= window.innerHeight && (actions.bottom <= bottom || getComputedStyle(el).overflowY === 'auto');
    })).toBe(true);
    await page.setViewportSize({ width: 1470, height: 880 });
    await page.keyboard.press('Escape');
    await join(second, 'disconnected');
    await expect(shared).toHaveCount(0);
    await expect(bar).toContainText('2 connected');
    await bar.locator('.studio-agents-more').click();
    await expect(page).toHaveURL(/view=agents/);
    await page.getByTitle('Close Agent Activity', { exact: true }).click();
    await expect(page).not.toHaveURL(/view=agents/);
    await join(connA, 'disconnected');
    await agentPresence(gCodexB, { connectionId: connB, transport: 'mcp-stdio', state: 'disconnected' });
    await expect(bar).toHaveCount(0);
    await page.reload();
    await expect(children).toHaveCount(3); // two Codex principals and one Claude
    await expect(children.filter({ hasText: /codex/i })).toHaveCount(2);
    await expect(page.getByTitle('Close Agent Activity', { exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp('workspace=' + wsId));
    await expect(side.getByRole('button', { name: 'PCA 样本检查', exact: true })).toHaveCount(1);
  });
});
