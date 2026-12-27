import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

const python = process.env.RHO_PYTHON ?? 'python3';
const pySkip = spawnSync(python, ['-c', 'import matplotlib, numpy, pandas']).status === 0
  ? false : 'Python with matplotlib, numpy and pandas is not available';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function buildTripsCsv(version) {
  const rows = ['trip_id,station,member,minutes'];
  for (let i = 1; i <= 24; i++) {
    const id = `T${String(i).padStart(4, '0')}`;
    if (version === 2 && i === 14) {
      // T0014 (casual) moved from Union Station to Downtown in v2.
      rows.push(`${id},Downtown,no,${10 + (i % 7)}`);
    } else {
      rows.push(`${id},Union Station,${i <= 11 ? 'yes' : 'no'},${10 + (i % 7)}`);
    }
  }
  if (version === 1) {
    rows.push('T0025,Downtown,yes,15');
    rows.push('T0026,Downtown,no,12');
  } else {
    // T0025 (member) moved from Downtown to Union Station in v2:
    // total counts stay 24 Union Station + 2 Downtown (byte-identical total.png),
    // while Union Station members rise from 11 to 12.
    rows.push('T0025,Union Station,yes,15');
    rows.push('T0026,Downtown,no,12');
  }
  return rows.join('\n') + '\n';
}

const tableDeclaration = {
  kind: 'table',
  path: 'trips.csv',
  format: {
    encoding: 'csv',
    columns: [
      { name: 'trip_id', type: 'string', nullValues: [] },
      { name: 'station', type: 'string', nullValues: [] },
      { name: 'member', type: 'string', nullValues: [] },
      { name: 'minutes', type: 'number', nullValues: [] },
    ],
    key: { column: 'trip_id', namespace: 'rides' },
  },
};

test('Phase 4: Work Graph bidirectional figure traceability, impact analysis, cutoff, caller isolation, enrichment invalidation and shared figure-origin selection', { skip: pySkip, timeout: 120000 }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-fig-graph-'));
  const work = path.join(root, 'work');
  await fs.mkdir(work);
  const cfg = { root, stateDir: path.join(root, '.service'), rscript: '/missing', coreBinary: '/missing', python, example: false, keepSessions: false };
  let service = await new RhoService(cfg).start();
  t.after(async () => {
    await service?.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await operator.call('project.open', { path: 'work' });
  const projectId = project.id;
  const person = new BrowserClient({ url: service.url });
  const call = (method, input = {}) => person.call(method, { projectId, ...input });

  // Run 1: write trips.csv v1, capture immutable versioned table resource, plot total.png & member.png.
  await fs.writeFile(path.join(work, 'trips.csv'), buildTripsCsv(1));
  const cap1 = await operator.call('resource.capture', { projectId, path: 'trips.csv', declaration: tableDeclaration });
  const res1 = { id: cap1.id, version: cap1.version };

  const run1 = await call('kernel.run', {
    language: 'python', changeId: 'bike-run-1', waitMs: 60000,
    code: `import pandas as pd, matplotlib.pyplot as plt
trips = pd.read_csv('trips.csv')
tot = trips.groupby('station').size()
fig, ax = plt.subplots(figsize=(5, 3))
ax.bar(tot.index, tot.values)
fig.savefig('total.png', dpi=100)
plt.close(fig)

mem = trips[trips['member'] == 'yes'].groupby('station').size()
fig2, ax2 = plt.subplots(figsize=(5, 3))
ax2.bar(mem.index, mem.values)
fig2.savefig('member.png', dpi=100)
plt.close(fig2)`,
  });
  assert.equal(run1.cell.state, 'done', JSON.stringify(run1.cell.outputs));
  const totalSaved1 = run1.cell.saved.find(s => s.path === 'total.png');
  const memberSaved1 = run1.cell.saved.find(s => s.path === 'member.png');
  assert.ok(totalSaved1 && memberSaved1, JSON.stringify(run1.cell.saved));

  const totalRead1 = await call('figure.read', { cellId: run1.cell.cellId, path: 'total.png', form: 'view' });
  const memberRead1 = await call('figure.read', { cellId: run1.cell.cellId, path: 'member.png', form: 'view' });
  const revTotal1Raw = totalRead1.figure.revision;
  const revMember1Raw = memberRead1.figure.revision;

  // Warm the Work Graph L2 cache BEFORE enriching figure bindings (no files or cells change during enrich).
  const preEnrichGraph = await call('graph.read', { mode: 'support', path: 'total.png' });
  const preEnrichRevs = preEnrichGraph.supportingFiles.find(f => f.path === 'total.png')?.figureRevisions ?? [];
  assert.ok(preEnrichRevs.some(f => f.revision === revTotal1Raw), 'raw Run 1 revision visible before enrichment');

  await pause(30);
  const beforeEnrich = new Date().toISOString();
  await pause(30);

  // Enrich Run 1 figures with verified table resource res1; this bumps index.changeMarker ONLY.
  const projRecord = service.state.projects.find(p => p.id === projectId);
  const figuresOwner = service.hosts.figuresFor(projRecord);
  const totalSource1 = totalRead1.record.sources[0].id;
  const memberSource1 = memberRead1.record.sources[0].id;
  const enrichedTotal1 = await figuresOwner.enrichBinding(revTotal1Raw, {
    sourceId: totalSource1, resource: res1, namespace: 'rides', keyColumn: 'trip_id', basis: 'observed',
  });
  const enrichedMember1 = await figuresOwner.enrichBinding(revMember1Raw, {
    sourceId: memberSource1, resource: res1, namespace: 'rides', keyColumn: 'trip_id', basis: 'observed',
  });
  const revTotal1 = enrichedTotal1.revision;
  const revMember1 = enrichedMember1.revision;
  assert.notEqual(revTotal1, revTotal1Raw, 'enrichment creates a successor revision without mutating raw revision');

  // Verify L2 Work Graph cache immediately invalidated via index.changeMarker!
  const postEnrichGraph = await call('graph.read', { mode: 'support', path: 'total.png' });
  const postEnrichRevs = postEnrichGraph.supportingFiles.find(f => f.path === 'total.png')?.figureRevisions ?? [];
  assert.ok(postEnrichRevs.some(f => f.revision === revTotal1), 'L2 cache invalidated by figure index changeMarker');

  // Persist a selection on revTotal1 (Union Station bar = 24 trips) and publish it to a shared channel with figure origin.
  const union1Keys = Array.from({ length: 24 }, (_, i) => `T${String(i + 1).padStart(4, '0')}`);
  const barLayer1 = totalRead1.record.marks[0];
  const unionIdx1 = barLayer1.members.findIndex(m => m.length === 24);
  assert.ok(unionIdx1 >= 0, 'Union Station bar with 24 members exists');
  const union1Mark = `0.${unionIdx1}`;
  const bar1Pick = await call('figure.select', {
    revision: revTotal1,
    marks: [union1Mark],
    note: 'Union Station baseline 24 trips',
    changeId: 'pick-union-run1',
  });
  assert.equal(bar1Pick.selection.revision, revTotal1);

  const sharedScope = { kind: 'shared', id: 'bike-review' };
  const sharedSet = await call('interaction.selection.set', {
    scope: sharedScope,
    expectedVersion: 0,
    changeId: 'share-union-run1',
    selection: {
      resource: res1,
      entities: union1Keys,
      origin: {
        kind: 'figure',
        revision: revTotal1,
        selectionId: bar1Pick.selection.selectionId,
      },
    },
  });
  assert.equal(sharedSet.version, 1);
  assert.equal(sharedSet.selection.origin.revision, revTotal1);
  // Stale expectedVersion fails cleanly and preserves the saved figure selection.
  await assert.rejects(
    call('interaction.selection.set', {
      scope: sharedScope,
      expectedVersion: 0,
      changeId: 'stale-share',
      selection: { resource: res1, entities: ['T0001'] },
    }),
    err => err?.error?.kind === 'stale',
  );
  assert.equal((await call('figure.read', { revision: revTotal1, form: 'selections' })).selections.length, 1);

  // Write project-notes.md with one explicit revision citation and one path-only mention,
  // plus create an annotation pinned to revTotal1.
  await fs.writeFile(path.join(work, 'project-notes.md'), [
    '# Project notes',
    '',
    '## Ridership audit',
    '',
    '### Key results',
    `- Union Station recorded 24 trips with 11 members in [total.png](total.png) (revision ${revTotal1}).`,
    '- Overall station totals are plotted in [total.png](total.png).',
    '',
  ].join('\n'));

  const noteRun1 = await call('annotation.create', {
    annotationId: 'note-run1-union',
    expectedVersion: 0,
    anchor: {
      kind: 'figure',
      figure: { path: 'total.png', revision: revTotal1, occurrenceId: enrichedTotal1.occurrenceId },
      marks: [union1Mark],
    },
    text: 'Check Union Station composition in Run 1',
    changeId: 'note-run1',
  });
  assert.ok(noteRun1.annotationId);

  await pause(30);
  const cutoffBetweenRuns = new Date().toISOString();
  await pause(30);

  // Run 2: mutate trips.csv so total.png is byte-identical while Union Station members rise 11 -> 12.
  await fs.writeFile(path.join(work, 'trips.csv'), buildTripsCsv(2));
  const cap2 = await operator.call('resource.capture', { projectId, path: 'trips.csv', declaration: tableDeclaration });
  const res2 = { id: cap2.id, version: cap2.version };
  assert.notEqual(res2.version, res1.version);

  const run2 = await call('kernel.run', {
    language: 'python', changeId: 'bike-run-2', waitMs: 60000,
    code: `trips = pd.read_csv('trips.csv')
tot = trips.groupby('station').size()
fig, ax = plt.subplots(figsize=(5, 3))
ax.bar(tot.index, tot.values)
fig.savefig('total.png', dpi=100)
plt.close(fig)

mem = trips[trips['member'] == 'yes'].groupby('station').size()
fig2, ax2 = plt.subplots(figsize=(5, 3))
ax2.bar(mem.index, mem.values)
fig2.savefig('member.png', dpi=100)
plt.close(fig2)`,
  });
  assert.equal(run2.cell.state, 'done', JSON.stringify(run2.cell.outputs));
  const totalSaved2 = run2.cell.saved.find(s => s.path === 'total.png');
  assert.equal(totalSaved2.sha256, totalSaved1.sha256, 'Run 1 and Run 2 total.png are byte-identical');

  const totalRead2 = await call('figure.read', { cellId: run2.cell.cellId, path: 'total.png', form: 'view' });
  const memberRead2 = await call('figure.read', { cellId: run2.cell.cellId, path: 'member.png', form: 'view' });
  const enrichedTotal2 = await figuresOwner.enrichBinding(totalRead2.figure.revision, {
    sourceId: totalRead2.record.sources[0].id, resource: res2, namespace: 'rides', keyColumn: 'trip_id', basis: 'observed',
  });
  const enrichedMember2 = await figuresOwner.enrichBinding(memberRead2.figure.revision, {
    sourceId: memberRead2.record.sources[0].id, resource: res2, namespace: 'rides', keyColumn: 'trip_id', basis: 'observed',
  });
  const revTotal2 = enrichedTotal2.revision;
  const revMember2 = enrichedMember2.revision;

  // --- Traversal 1: From Figure Revision -> Producer Step, Inputs & Citations ---
  const pathSupport = await call('graph.read', { mode: 'support', path: 'total.png' });
  const totalRevs = pathSupport.supportingFiles.find(f => f.path === 'total.png')?.figureRevisions ?? [];
  assert.ok(totalRevs.some(f => f.revision === revTotal1), 'Run 1 revision listed for total.png');
  assert.ok(totalRevs.some(f => f.revision === revTotal2), 'Run 2 revision listed for total.png');

  const fig1Sup = await call('graph.read', { mode: 'support', figureRevision: revTotal1 });
  assert.equal(fig1Sup.found, true);
  assert.equal(fig1Sup.figureSupport.revision, revTotal1);
  assert.equal(fig1Sup.figureSupport.producerStep?.cellId, run1.cell.cellId);
  assert.ok(fig1Sup.figureSupport.inputs.some(i => i.resource?.id === res1.id && i.resource?.version === res1.version));
  assert.equal(fig1Sup.figureSupport.explicitCitations.claims.length, 1, 'explicit citation matched by revision ID');
  assert.ok(fig1Sup.figureSupport.explicitCitations.claims[0].text.includes(revTotal1));
  assert.equal(fig1Sup.figureSupport.explicitCitations.annotations.length, 1);
  assert.equal(fig1Sup.figureSupport.explicitCitations.annotations[0].annotationId, noteRun1.annotationId);
  assert.equal(fig1Sup.figureSupport.pathMentionClaims.length, 1, 'path-only mention kept separate from explicit citation');

  const fig2Sup = await call('graph.read', { mode: 'support', figureRevision: revTotal2 });
  assert.equal(fig2Sup.figureSupport.producerStep?.cellId, run2.cell.cellId);
  assert.equal(fig2Sup.figureSupport.explicitCitations.annotations.length, 0, 'Run 1 pinned annotation must NOT attach to Run 2');

  // --- Traversal 2: From Entity Key -> All Figures (version-exact, partial overlap honest) ---
  const entityT25v2 = await call('graph.read', {
    mode: 'support',
    entity: { resource: res2, namespace: 'rides', keyColumn: 'trip_id', keys: ['T0025'] },
  });
  assert.equal(entityT25v2.entityFigures.authorized, true);
  assert.equal(entityT25v2.entityFigures.hits.length, 2, 'T0025 in v2 appears in BOTH total.png and member.png of Run 2');
  const hitTotal2 = entityT25v2.entityFigures.hits.find(h => h.revision === revTotal2);
  const hitMember2 = entityT25v2.entityFigures.hits.find(h => h.revision === revMember2);
  assert.ok(hitTotal2 && hitMember2, JSON.stringify(entityT25v2.entityFigures.hits));
  assert.equal(hitTotal2.marks[0].overlap, '1/24');
  assert.equal(hitTotal2.marks[0].partial, true);
  assert.equal(hitMember2.marks[0].overlap, '1/12');
  assert.equal(hitMember2.marks[0].partial, true);
  assert.equal(entityT25v2.entityFigures.hits.some(h => h.revision === revTotal1 || h.revision === revMember1), false, 'v2 query must NOT match v1 figures');

  // Querying all 24 Union Station v1 keys intersects 24/24 in total1 and 11/11 in member1.
  const entityUnion1 = await call('graph.read', {
    mode: 'support',
    entity: { resource: res1, namespace: 'rides', keyColumn: 'trip_id', keys: union1Keys },
  });
  const hitTotal1 = entityUnion1.entityFigures.hits.find(h => h.revision === revTotal1);
  const hitMember1 = entityUnion1.entityFigures.hits.find(h => h.revision === revMember1);
  assert.equal(hitTotal1?.marks[0]?.overlap, '24/24');
  assert.equal(hitTotal1?.marks[0]?.partial, false);
  assert.equal(hitMember1?.marks[0]?.overlap, '11/11');
  assert.equal(hitMember1?.marks[0]?.partial, false);

  // --- Traversal 3: From Changed Input -> Impact Scope ---
  const impactRes = await call('graph.read', { mode: 'support', path: 'trips.csv', inputResource: res2 });
  assert.ok(impactRes.impact, 'impact block returned');
  const depRev1 = impactRes.impact.dependentFigures.find(f => f.revision === revTotal1);
  const depRev2 = impactRes.impact.dependentFigures.find(f => f.revision === revTotal2);
  assert.ok(depRev1 && depRev2, JSON.stringify(impactRes.impact.dependentFigures));
  assert.equal(depRev1.matchesInputVersion, false, 'Run 1 figure marked stale against v2 input');
  assert.equal(depRev2.matchesInputVersion, true, 'Run 2 figure matches v2 input');
  assert.ok(impactRes.impact.affectedAnnotations.some(a => a.annotationId === noteRun1.annotationId));
  assert.equal(impactRes.impact.affectedClaims.explicitCitations.length, 1);
  assert.equal(impactRes.impact.affectedClaims.pathMentions.length, 1);

  // --- Restricted Caller Isolation (graph.read WITHOUT figure.read) ---
  const restrictedFile = path.join(root, 'restricted-agent.json');
  await service.agentConnection(projectId, 'restricted-reader', restrictedFile, ['graph.read']);
  const restricted = await RhoClient.fromFile(restrictedFile);
  const denied = await restricted.call('graph.read', {
    projectId,
    mode: 'support',
    entity: { resource: res2, namespace: 'rides', keyColumn: 'trip_id', keys: ['T0025'] },
  });
  assert.equal(denied.entityFigures.authorized, false, 'restricted caller without figure.read must not read figure entity membership');
  assert.deepEqual(denied.entityFigures.hits, []);

  // --- Historical Cutoff (`before`) applies to both occurrences AND enrichedAt ---
  const histBetween = await call('graph.read', { mode: 'support', path: 'total.png', before: cutoffBetweenRuns });
  const histRevs = histBetween.supportingFiles.find(f => f.path === 'total.png')?.figureRevisions ?? [];
  assert.ok(histRevs.some(f => f.revision === revTotal1), 'Run 1 visible before cutoff');
  assert.equal(histRevs.some(f => f.revision === revTotal2), false, 'Run 2 hidden before cutoff');

  const histEntityBetween = await call('graph.read', {
    mode: 'support',
    entity: { resource: res2, namespace: 'rides', keyColumn: 'trip_id', keys: ['T0025'] },
    before: cutoffBetweenRuns,
  });
  assert.deepEqual(histEntityBetween.entityFigures.hits, [], 'Run 2 entity hits excluded before cutoff');

  const histBeforeEnrich = await call('graph.read', {
    mode: 'support',
    entity: { resource: res1, namespace: 'rides', keyColumn: 'trip_id', keys: ['T0004'] },
    before: beforeEnrich,
  });
  assert.deepEqual(histBeforeEnrich.entityFigures.hits, [], 'post-cutoff enrichedAt bindings must NOT appear before enrichment timestamp');

  // --- Restart survival of both figure selection and shared selection with figure origin ---
  await service.close({ stopSessions: true });
  service = await new RhoService(cfg).start();
  const personAfter = new BrowserClient({ url: service.url });
  const sharedAfter = await personAfter.call('interaction.selection.read', { projectId, scope: sharedScope });
  assert.equal(sharedAfter.version, 1);
  assert.equal(sharedAfter.selection.origin.revision, revTotal1);
  assert.equal(sharedAfter.selection.entities.length, 24);
  const figSelsAfter = await personAfter.call('figure.read', { projectId, revision: revTotal1, form: 'selections' });
  assert.equal(figSelsAfter.selections.length, 1);
});

test('Phase 4 Chrome: versioned TableView and FigureView link strictly within matching table resource versions and render cleanly at desktop and narrow widths', { skip: pySkip, timeout: 120000 }, async t => {
  const root = await fs.mkdtemp(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'rho-fig-link-ui-'));
  const work = path.join(root, 'work');
  await fs.mkdir(work);
  const cfg = { root, stateDir: path.join(root, '.service'), rscript: '/missing', coreBinary: '/missing', python, example: false, keepSessions: false };
  const service = await new RhoService(cfg).start();
  let browser;
  t.after(async () => {
    await browser?.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await operator.call('project.open', { path: 'work' });
  const projectId = project.id;
  const person = new BrowserClient({ url: service.url });
  const call = (method, input = {}) => person.call(method, { projectId, ...input });

  // Capture trips.csv v1 and v2 as two distinct versioned table resources.
  await fs.writeFile(path.join(work, 'trips.csv'), buildTripsCsv(1));
  const cap1 = await operator.call('resource.capture', { projectId, path: 'trips.csv', declaration: tableDeclaration });
  const res1 = { id: cap1.id, version: cap1.version };

  // Plot total.png from v1 and bind it explicitly to res1.
  const run1 = await call('kernel.run', {
    language: 'python', changeId: 'ui-run-1', waitMs: 60000,
    code: `import pandas as pd, matplotlib.pyplot as plt
trips = pd.read_csv('trips.csv')
tot = trips.groupby('station').size()
fig, ax = plt.subplots(figsize=(5, 3))
ax.bar(tot.index, tot.values)
fig.savefig('total.png', dpi=100)
plt.close(fig)`,
  });
  assert.equal(run1.cell.state, 'done', JSON.stringify(run1.cell.outputs));
  const totalRead1 = await call('figure.read', { cellId: run1.cell.cellId, path: 'total.png', form: 'view' });
  const enriched1 = await service.hosts.figuresFor(service.state.projects.find(p => p.id === projectId)).enrichBinding(totalRead1.figure.revision, {
    sourceId: totalRead1.record.sources[0].id, resource: res1, namespace: 'rides', keyColumn: 'trip_id', basis: 'observed',
  });
  const mediaRes = await operator.call('resource.capture', {
    projectId, path: 'total.png', declaration: { kind: 'media', path: 'total.png', format: { mimeType: 'image/png' } },
  });

  // Write v2 and capture it as res2.
  await fs.writeFile(path.join(work, 'trips.csv'), buildTripsCsv(2));
  const cap2 = await operator.call('resource.capture', { projectId, path: 'trips.csv', declaration: tableDeclaration });
  const res2 = { id: cap2.id, version: cap2.version };

  const { catalog } = await call('observation.snapshot');
  const media = catalog.components.find(c => c.id === 'rho.media');
  const table = catalog.components.find(c => c.id === 'rho.table');
  await call('composition.apply', {
    compositionId: 'workspace', changeId: 'open-linked', expectedVersion: 0,
    operations: [{ op: 'replace', rootId: 'root', nodes: [
      { id: 'root', kind: 'group', children: ['left', 'mid', 'right'], presentation: { mode: 'split', axis: 'horizontal', weights: [36, 32, 32] } },
      { id: 'left', kind: 'group', children: ['v-fig'] },
      { id: 'mid', kind: 'group', children: ['v-tab-v1'] },
      { id: 'right', kind: 'group', children: ['v-tab-v2'] },
      { id: 'v-fig', kind: 'view', component: media.id, version: media.version,
        props: { title: 'total.png' },
        bindings: { data: { id: mediaRes.id, version: mediaRes.version } } },
      { id: 'v-tab-v1', kind: 'view', component: table.id, version: table.version,
        props: { title: 'trips v1' }, bindings: { data: res1 } },
      { id: 'v-tab-v2', kind: 'view', component: table.id, version: table.version,
        props: { title: 'trips v2' }, bindings: { data: res2 } },
    ] }],
  });

  ({ browser } = await launchCaptureBrowser());
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const consoleErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => consoleErrors.push(String(err)));

  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');
  await page.locator('[data-rho-figure-state="ready"]').waitFor({ timeout: 20000 });
  // Wait for both TableViews to load rows.
  await page.locator('.ag-row').first().waitFor({ timeout: 20000 });

  // Click the second bar (Union Station, 24 members) in total.png (bound to res1).
  await page.locator('[data-rho]').nth(1).click();
  await page.getByText('1 bar selected', { exact: true }).waitFor({ timeout: 10000 });

  // Exactly ONE table link pill should appear (on trips v1), NOT two (trips v2 must ignore v1 figure selection)!
  await page.locator('.rho-table-link-pill').first().waitFor({ timeout: 10000 });
  const pillCount = await page.locator('.rho-table-link-pill').count();
  assert.equal(pillCount, 1, 'only trips v1 (matching bound resource version) highlights rows from v1 figure');
  if (process.env.RHO_TEST_SHOTS) {
    await fs.mkdir(process.env.RHO_TEST_SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.RHO_TEST_SHOTS, 'figure-link-desktop.png') });
  }

  // Verify narrow width renders without console or page errors.
  await page.setViewportSize({ width: 820, height: 760 });
  await pause(200);
  if (process.env.RHO_TEST_SHOTS) {
    await page.screenshot({ path: path.join(process.env.RHO_TEST_SHOTS, 'figure-link-narrow.png') });
  }
  const figVisible = await page.locator('[data-rho-figure-state="ready"]').isVisible();
  assert.equal(figVisible, true, 'figure remains visible at narrow width');
  assert.deepEqual(consoleErrors, [], `unexpected browser console errors: ${consoleErrors.join('; ')}`);
});
