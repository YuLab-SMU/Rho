import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const distBase = process.env.RHO_TEST_DIST_DIR
  ? pathToFileURL(path.resolve(process.env.RHO_TEST_DIST_DIR) + path.sep)
  : new URL('../dist/', import.meta.url);

const { WorkLayersService } = await import(new URL('graph/service.js', distBase));
const {
  GraphSynthesizer,
  buildEvidencePacket,
  buildLayersFromProjection,
  graphSynthesisLimits,
  parseAndGroundSynthesis,
} = await import(new URL('graph/synthesizer.js', distBase));
const { bindInquiryToLayers } = await import(new URL('graph/inquiry-binding.js', distBase));
const {
  mapNotesPath,
  projectWorkFingerprint,
  readInquiryWeb,
  writeSynthesizedGraphNotes,
} = await import(new URL('graph/map-notes.js', distBase));
const {
  computeBrowserGrantFingerprint,
  evaluateCommonPermission,
  overlayServerClaimsStrict,
} = await import(new URL('graph/evidence-deps.js', distBase));
const { notesMeaning } = await import(new URL('notes-meaning.js', distBase));
const { buildWorkGraph, foldVersions } = await import(new URL('work-graph.js', distBase));
const { buildWorkLayers } = await import(new URL('work-layers.js', distBase));

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const ozoneNotes = (rows = [
  ['May', '05', '24', '24.125'],
  ['June', '06', '9', '29.444444'],
  ['August', '08', '23', '60.000'],
], extraTail = '') => [
  '# Project notes',
  '',
  '## Ozone',
  '',
  '### Key results',
  ...rows.map(([label, key, n, mean]) =>
    `- Finding: ${label} [check month_key=month-${key}, n=${n}, mean_ozone=${mean}, unit=ppb, filter=complete] [table](result.csv) [method](method.md) [code](monthly.R).`),
  '- Finding: Control baseline stays flat at 12.0 [check group=ctrl, val=12.0] [table](control.csv).',
  extraTail,
].join('\n');

const ozoneTable = [
  'month_key,n,mean_ozone,unit,filter',
  'month-05,24,24.125,ppb,complete',
  'month-06,9,29.444444,ppb,complete',
  'month-08,23,60,ppb,complete',
  '',
].join('\n');

const ozoneCode = (inputCsv = 'daily.csv', rule = '"complete"') => [
  `raw <- read.csv("${inputCsv}")`,
  `filter <- ${rule}`,
  'write.csv(monthly, "result.csv")',
  'stop("graph read must never execute R")',
  '',
].join('\n');

async function makeTempProject(t, id = 'proj-wp11') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp11-')));
  const root = path.join(dir, 'project');
  await fs.mkdir(root, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const nativeSources = Object.fromEntries(
    ['codexHome', 'claudeConfigDir', 'antigravityDir', 'opencodeDataDir'].map(k => [k, path.join(dir, k)]),
  );
  const service = new WorkLayersService({ nativeSources });
  t.after(() => service.close());
  const project = { id, root, name: id };
  const put = async (rel, text) => {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, text, 'utf8');
  };
  return { dir, root, project, service, put };
}

test('1. Plan 2 §03: Unified ClaimSelector mapping, removed greedy fallbacks, and bidirectional abstention (0% misbinding, 100% valid 1-to-1)', async t => {
  const { project, service, put } = await makeTempProject(t, 'ozone-alpha');
  await put('daily.csv', 'n\n111\n');
  await put('result.csv', ozoneTable);
  await put('control.csv', 'group,val\nctrl,12.0\n');
  await put('monthly.R', ozoneCode());
  await put('method.md', 'filter = "complete"\n');
  await put('results/nested_extra.csv', 'k,v\na,1\n');
  await put('project-notes.md', ozoneNotes());

  const { projection } = await service.syncProject(project, {});
  const mayClaim = projection.claims.find(c => c.text.includes('May'));
  const juneClaim = projection.claims.find(c => c.text.includes('June'));
  const augClaim = projection.claims.find(c => c.text.includes('August'));
  assert.ok(mayClaim && juneClaim && augClaim);
  assert.equal(mayClaim.selector?.projectId, 'ozone-alpha');
  assert.equal(juneClaim.selector?.projectId, 'ozone-alpha');
  assert.match(mayClaim.evidenceDependencySig ?? '', /^[a-f0-9]{64}$/);

  const layers = await buildLayersFromProjection(project, projection);
  const fp = projectWorkFingerprint(layers, projection.claimDependencySigs);

  // 1a. Synthesizer removes basename fallback, first-touch fallback, and first-line fallback;
  //     exact targeted claims bind 100%, while global summary strictly abstains from byClaim!
  const rawSynth = JSON.stringify({
    headline: 'Ozone monthly findings summary',
    nodes: [
      {
        id: 'n-may',
        kind: 'finding',
        scope: 'claim',
        claimId: mayClaim.id,
        title: 'May ozone mean is 24.125 ppb',
        summary: 'May recorded n=24 observations with mean 24.125 ppb.',
        metrics: ['24.125 ppb'],
        files: ['result.csv', 'nested_extra.csv'], // bare basename `nested_extra.csv` MUST be dropped!
        sources: [], // empty sources MUST NOT hijack first touch or lines[0]!
      },
      {
        id: 'n-june',
        kind: 'finding',
        scope: 'claim',
        claimId: juneClaim.id,
        title: 'June ozone mean is 29.444444 ppb',
        summary: 'June recorded n=9 observations with mean 29.444444 ppb.',
        metrics: ['29.444444 ppb'],
        files: ['result.csv'],
        sources: [],
      },
      {
        id: 'n-global',
        kind: 'finding',
        scope: 'line',
        title: 'Overall ozone monthly overview',
        summary: 'All months in result.csv summarize ozone concentration.',
        files: ['result.csv'],
        sources: [],
      },
      {
        id: 'n-unannotated-shared',
        kind: 'finding',
        title: 'Shared table note without month discriminator',
        summary: 'Summary referencing result.csv without identifying a specific month.',
        files: ['result.csv'],
        sources: [],
      },
      {
        id: 'n-orphan',
        kind: 'anomaly',
        title: 'Detached observation with no files or sources',
        summary: 'Cannot be assigned to any work line.',
        files: [],
        sources: [],
      },
    ],
    edges: [
      { from: 'n-may', to: 'n-june', relation: 'supports', label: 'same table' },
    ],
  });

  const { web, autoNotes } = parseAndGroundSynthesis(
    rawSynth,
    { version: fp, agent: 'TestAgent', model: 'synth-v1' },
    layers,
    projection.files,
    { notesText: projection.notesText, projectId: project.id },
  );

  // Basename fallback removed: `nested_extra.csv` (real path `results/nested_extra.csv`) MUST be dropped!
  assert.deepEqual(web.nodes.find(n => n.id === 'n-may').files, ['result.csv']);
  // First-touch & first-line fallbacks removed: empty `sources` stays `[]`, no forced `autoNotes`!
  assert.deepEqual(web.nodes.find(n => n.id === 'n-may').sources, []);
  assert.equal(autoNotes.length, 0);

  const binding = bindInquiryToLayers(layers, web, { notesText: projection.notesText, projectId: project.id });
  // Valid 1-to-1 bindings stay 100% accurate!
  assert.equal(binding.byClaim.get(mayClaim.id)?.id, 'n-may');
  assert.equal(binding.byClaim.get(juneClaim.id)?.id, 'n-june');
  assert.equal(binding.byClaim.has(augClaim.id), false, 'August must NOT be hijacked by global/shared-path nodes');
  // Global summary, ambiguous shared-path node, and detached orphan strictly abstain!
  assert.equal(binding.abstained.find(a => a.inquiry.id === 'n-global')?.reason, 'global-summary');
  assert.equal(binding.abstained.find(a => a.inquiry.id === 'n-unannotated-shared')?.reason, 'global-summary');
  assert.equal(binding.abstained.find(a => a.inquiry.id === 'n-orphan')?.reason, 'missing-line-target');
  assert.equal([...binding.byLine.values()].flatMap(l => l.turningPoints).some(n => n.id === 'n-orphan'), false, 'orphan must NOT fall back to lines[0]');

  // 1b. Same-table reordered rows (June moved BEFORE May): June stays on June, May stays on May!
  await put('project-notes.md', ozoneNotes([
    ['June', '06', '9', '29.444444'],
    ['August', '08', '23', '60.000'],
    ['May', '05', '24', '24.125'],
  ]));
  const reordered = (await service.syncProject(project, {})).projection;
  const reorderedLayers = await buildLayersFromProjection(project, reordered);
  const reorderedBinding = bindInquiryToLayers(reorderedLayers, web, { notesText: reordered.notesText, projectId: project.id });
  assert.equal(reorderedBinding.byClaim.get(mayClaim.id)?.id, 'n-may');
  assert.equal(reorderedBinding.byClaim.get(juneClaim.id)?.id, 'n-june');

  // Unannotated June-specific explanation MUST bind ONLY to June (never hijacked by May even if May appears first!)
  const unannotatedJuneWeb = {
    version: fp,
    headline: 'June ozone check',
    agent: 'TestAgent',
    model: 'm1',
    at: new Date().toISOString(),
    nodes: [{
      id: 'u-june',
      kind: 'finding',
      title: 'June mean ozone is 29.444444 ppb',
      summary: 'June (month-06) shows higher ozone than May.',
      files: ['result.csv'],
      sources: [],
    }],
    edges: [],
  };
  // Note: mentions BOTH June and May -> multi-month summary MUST abstain instead of guessing!
  const multiMonthBinding = bindInquiryToLayers(layers, unannotatedJuneWeb, { notesText: projection.notesText, projectId: project.id });
  assert.equal(multiMonthBinding.byClaim.size, 0, 'multi-month unannotated node must abstain');
  // Pure June-only unannotated node binds strictly to June, NEVER May!
  unannotatedJuneWeb.nodes[0].summary = 'June (month-06) recorded n=9 observations.';
  const juneOnlyBinding = bindInquiryToLayers(layers, unannotatedJuneWeb, { notesText: projection.notesText, projectId: project.id });
  assert.equal(juneOnlyBinding.byClaim.get(juneClaim.id)?.id, 'u-june');
  assert.equal(juneOnlyBinding.byClaim.has(mayClaim.id), false);

  // 1c. Edited wording (`May -> Mayy`): saved May synthesis MUST abstain (0% misbinding)!
  const mayyNotes = ozoneNotes().replace('Finding: May ', 'Finding: Mayy ');
  await put('project-notes.md', mayyNotes);
  const mayyProj = (await service.syncProject(project, {})).projection;
  const mayyLayers = await buildLayersFromProjection(project, mayyProj);
  const mayyBinding = bindInquiryToLayers(mayyLayers, web, { notesText: mayyProj.notesText, projectId: project.id });
  assert.equal(mayyBinding.byClaim.has(mayClaim.id), false, 'May -> Mayy edit must NEVER keep stale May binding');
  assert.equal(mayyBinding.abstained.find(a => a.inquiry.id === 'n-may')?.reason, 'renamed-or-missing-claim');
  assert.equal(mayyBinding.byClaim.get(juneClaim.id)?.id, 'n-june', 'unchanged June stays 100% bound');

  // 1d. Draft-vs-saved divergence (`dirty: true` buffer with `May -> Mayy`): marks diverged claim ambiguous!
  await put('project-notes.md', ozoneNotes());
  await service.syncProject(project, {});
  const draftProj = (await service.syncProject(project, {
    readNotesBuffer: async () => ({ text: mayyNotes, modifiedAt: Date.now(), dirty: true, version: 99 }),
  })).projection;
  const draftMayy = draftProj.claims.find(c => c.text.includes('Mayy'));
  const draftJune = draftProj.claims.find(c => c.text.includes('June'));
  assert.equal(draftMayy?.ambiguous, true, 'diverged draft claim must be marked ambiguous');
  assert.equal(draftJune?.ambiguous, undefined, 'unchanged June stays non-ambiguous');
  const draftLayers = await buildLayersFromProjection(project, draftProj);
  const draftBinding = bindInquiryToLayers(draftLayers, web, { notesText: draftProj.notesText, projectId: project.id });
  assert.equal(draftBinding.byClaim.has(draftMayy.id), false);
  assert.equal(draftBinding.byClaim.get(draftJune.id)?.id, 'n-june');

  // 1e. Duplicate identical sentences (`ambiguous: true`): 0% misbinding on server, binding, AND browser overlay!
  const dupNotes = [
    '# Project notes',
    '',
    '## Replicates',
    '',
    '### Key results',
    '- Rate increased by 10% ([result.csv](result.csv)).',
    '- Rate increased by 10% ([result.csv](result.csv)).',
  ].join('\n');
  await put('project-notes.md', dupNotes);
  const dupProj = (await service.syncProject(project, {})).projection;
  assert.equal(dupProj.claims.length, 2);
  assert.equal(dupProj.claims[0].ambiguous, true);
  assert.equal(dupProj.claims[1].ambiguous, true);
  const dupLayers = await buildLayersFromProjection(project, dupProj);
  const dupWeb = {
    version: fp, headline: 'Duplicate test', agent: 'Test', model: null, at: new Date().toISOString(),
    nodes: [{ id: 'dup-1', kind: 'finding', claimId: dupProj.claims[0].id, title: 'Rate up 10%', summary: 'Rate increased.', files: ['result.csv'], sources: [] }],
    edges: [],
  };
  const dupBind = bindInquiryToLayers(dupLayers, dupWeb, { notesText: dupNotes, projectId: project.id });
  assert.equal(dupBind.byClaim.size, 0, 'ambiguous duplicate claims must NEVER bind');
  assert.equal(dupBind.abstained[0]?.reason, 'ambiguous-claim');

  // Browser `overlayServerClaimsStrict` must NEVER bind duplicate or ambiguous claims by "first same-line same-text"!
  const browserGraph = foldVersions(buildWorkGraph({ turns: [], files: dupProj.files, project, kindOf: () => null, now: Date.now() }));
  const browserLayers = buildWorkLayers({
    turns: [], graph: browserGraph, project, projectId: project.id,
    meanings: notesMeaning(dupNotes, { projectId: project.id }), projectFiles: dupProj.files, now: Date.now(),
  });
  const overlayRes = overlayServerClaimsStrict(browserLayers.claims, dupProj.claims, { projectId: project.id, notesText: dupNotes });
  assert.equal(overlayRes.matchedCount, 0, 'browser overlay must strictly abstain on ambiguous duplicate claims');
  assert.equal(overlayRes.ambiguousIds.length, 2);

  // 1f. Cross-project identical June notes: distinct claimIds & 0% cross-project misbinding!
  const beta = await makeTempProject(t, 'ozone-beta');
  await beta.put('daily.csv', 'n\n111\n');
  await beta.put('result.csv', ozoneTable);
  await beta.put('control.csv', 'group,val\nctrl,12.0\n');
  await beta.put('monthly.R', ozoneCode());
  await beta.put('method.md', 'filter = "complete"\n');
  await beta.put('project-notes.md', ozoneNotes());
  const betaProj = (await beta.service.syncProject(beta.project, {})).projection;
  const betaJune = betaProj.claims.find(c => c.text.includes('June'));
  assert.notEqual(betaJune.id, juneClaim.id, 'identical June notes across independent projects must NEVER share claimId');
  const betaLayers = await buildLayersFromProjection(beta.project, betaProj);
  const crossProjBinding = bindInquiryToLayers(betaLayers, web, { notesText: betaProj.notesText, projectId: beta.project.id });
  assert.equal(crossProjBinding.byClaim.size, 0, 'Project Alpha InquiryWeb must NEVER bind onto Project Beta claims');
});

test('2. WP-10 cold table transition summaries wired end-to-end through WorkLayersService (zero writes / zero [check])', async t => {
  const { root, project, service, put } = await makeTempProject(t, 'pdac-cold');
  const v1Lines = ['sample_id,exocrine_score'];
  const v2Lines = ['sample_id,exocrine_score'];
  for (let i = 1; i <= 140; i++) v1Lines.push(`S${i},${(1 + i * 0.1).toFixed(1)}`);
  for (let i = 1; i <= 48; i++) v2Lines.push(`S${i},0`);
  const v1 = v1Lines.join('\n') + '\n';
  const v2 = v2Lines.join('\n') + '\n';
  const v1Sha = sha256(v1);

  await put('.rho/plugins/snapshots/' + v1Sha, v1);
  await put('results/pdac.csv', v1);
  await put('project-notes.md', '# Notes\n\n## PDAC\n\n### Key results\n- Exocrine scores remain positive across 140 samples ([results/pdac.csv](results/pdac.csv)).\n');

  // Prime baseline ledger at v1 (claim has NO [check] marker at all!).
  const p1 = (await service.syncProject(project, {})).projection;
  assert.equal(p1.claims[0].stale, false);
  assert.equal(p1.claims[0].tableTransitions, undefined);

  // Overwrite pdac.csv with collapsed 48-row all-zero v2.
  await put('results/pdac.csv', v2);
  service.invalidate(project.id);
  const { hot, projection: p2 } = await service.syncProject(project, {});
  assert.equal(p2.claims[0].stale, true);
  assert.equal(p2.claims[0].tableTransitions?.length, 1);
  const tr = p2.claims[0].tableTransitions[0];
  assert.equal(tr.status, 'computed');
  assert.equal(tr.rowsOld, 140);
  assert.equal(tr.rowsNew, 48);
  assert.equal(tr.columnChanges[0]?.column, 'exocrine_score');
  assert.equal(tr.columnChanges[0]?.allNonZeroCollapsedToZero, true);

  // Also available via `hot.read({ mode: 'support' })`!
  const sup = hot.read({ mode: 'support', claimId: p2.claims[0].id });
  assert.equal(sup.claim.tableTransitions?.[0]?.rowsNew, 48);
});

test('3. Plan 2 §04: Ozone 10-step invalidation matrix (daily.csv 111 -> 116 -> 117 -> 111 = 100% exact; trailing comments = 0% false invalidation)', async t => {
  const { project, service, put } = await makeTempProject(t, 'ozone-matrix');
  await put('daily.csv', 'n\n111\n');
  await put('result.csv', ozoneTable);
  await put('control.csv', 'group,val\nctrl,12.0\n');
  await put('monthly.R', ozoneCode());
  await put('method.md', 'filter = "complete"\n');
  await put('project-notes.md', ozoneNotes());

  const readState = async () => {
    const { projection } = await service.syncProject(project, {});
    const layers = await buildLayersFromProjection(project, projection);
    const fp = projectWorkFingerprint(layers, projection.claimDependencySigs);
    const byName = (label) => projection.claims.find(c => c.text.includes(label));
    return { projection, layers, fp, may: byName('May'), june: byName('June'), aug: byName('August'), ctrl: byName('Control') };
  };

  // Step 1: Baseline daily.csv = 111
  const s1 = await readState();
  assert.equal(s1.may.stale, false);
  const buildWebAt = (state, label) => ({
    version: state.fp,
    headline: `Ozone synthesis ${label}`,
    agent: 'TestSynth',
    model: 'm1',
    at: new Date().toISOString(),
    claimDependencySigs: { ...state.projection.claimDependencySigs },
    nodes: [
      { id: 'n-may', kind: 'finding', scope: 'claim', claimId: state.may.id, claimSelector: state.may.selector, claimDependencySig: state.may.evidenceDependencySig, title: `May recommendation (${label})`, summary: 'May mean 24.125 ppb.', files: ['result.csv'], sources: [] },
      { id: 'n-june', kind: 'finding', scope: 'claim', claimId: state.june.id, claimSelector: state.june.selector, claimDependencySig: state.june.evidenceDependencySig, title: `June recommendation (${label})`, summary: 'June mean 29.444444 ppb.', files: ['result.csv'], sources: [] },
      { id: 'n-ctrl', kind: 'finding', scope: 'claim', claimId: state.ctrl.id, claimSelector: state.ctrl.selector, claimDependencySig: state.ctrl.evidenceDependencySig, title: `Control (${label})`, summary: 'Control 12.0.', files: ['control.csv'], sources: [] },
    ],
    edges: [],
  });
  const web111 = buildWebAt(s1, '111');
  const bind1 = bindInquiryToLayers(s1.layers, web111, { notesText: s1.projection.notesText, projectId: project.id });
  assert.equal(bind1.byClaim.get(s1.may.id)?.title, 'May recommendation (111)');
  assert.equal(bind1.byClaim.get(s1.ctrl.id)?.title, 'Control (111)');

  // Step 2: daily.csv 111 -> 116 (result.csv NOT regenerated)
  await put('daily.csv', 'n\n116\n');
  const s2 = await readState();
  assert.equal(s2.may.stale, true);
  assert.notEqual(s2.may.evidenceDependencySig, s1.may.evidenceDependencySig, 'Step 2: 111 -> 116 must invalidate May sig');
  assert.notEqual(s2.june.evidenceDependencySig, s1.june.evidenceDependencySig, 'Step 2: 111 -> 116 must invalidate June sig');
  assert.notEqual(s2.aug.evidenceDependencySig, s1.aug.evidenceDependencySig, 'Step 2: 111 -> 116 must invalidate August sig');
  assert.equal(s2.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig, 'Step 2: unrelated Control claim must keep identical sig');
  assert.notEqual(s2.projection.claimsRevisionSig, s1.projection.claimsRevisionSig);
  assert.notEqual(s2.fp, s1.fp);
  // Old 111 recommendations for May/June are cleared immediately while Control stays valid!
  const bind2 = bindInquiryToLayers(s2.layers, web111, { notesText: s2.projection.notesText, projectId: project.id });
  assert.equal(bind2.byClaim.has(s2.may.id), false, 'stale 111 May recommendation must be cleared immediately');
  assert.equal(bind2.byClaim.has(s2.june.id), false, 'stale 111 June recommendation must be cleared immediately');
  assert.ok(bind2.invalidatedClaimIds.has(s2.may.id));
  assert.equal(bind2.byClaim.get(s2.ctrl.id)?.title, 'Control (111)', 'unrelated Control recommendation remains valid');

  // Step 3: Re-synthesize at 116
  const web116 = buildWebAt(s2, '116');
  const bind3 = bindInquiryToLayers(s2.layers, web116, { notesText: s2.projection.notesText, projectId: project.id });
  assert.equal(bind3.byClaim.get(s2.may.id)?.title, 'May recommendation (116)');

  // Step 4: daily.csv 116 -> 117 (EXACT SAME 6-byte length, result.csv STILL NOT regenerated!)
  // Wait 5ms or rely on changeKey; overwrite in place without calling invalidate()!
  await put('daily.csv', 'n\n117\n');
  const s4 = await readState();
  assert.equal(s4.may.stale, true);
  assert.notEqual(s4.may.evidenceDependencySig, s2.may.evidenceDependencySig, 'Step 4: 116 -> 117 MUST change May sig!');
  assert.notEqual(s4.june.evidenceDependencySig, s2.june.evidenceDependencySig, 'Step 4: 116 -> 117 MUST change June sig!');
  assert.notEqual(s4.aug.evidenceDependencySig, s2.aug.evidenceDependencySig, 'Step 4: 116 -> 117 MUST change August sig!');
  assert.notEqual(s4.projection.claimsRevisionSig, s2.projection.claimsRevisionSig, 'Step 4: claimsRevisionSig MUST update on 116 -> 117!');
  assert.notEqual(s4.fp, s2.fp, 'Step 4: projectWorkFingerprint MUST update on 116 -> 117!');
  assert.equal(s4.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig, 'Step 4: Control remains 100% untouched');
  const bind4 = bindInquiryToLayers(s4.layers, web116, { notesText: s4.projection.notesText, projectId: project.id });
  assert.equal(bind4.byClaim.has(s4.may.id), false, 'Step 4: 116 recommendations MUST be cleared immediately on 117');
  assert.ok(bind4.invalidatedClaimIds.has(s4.may.id));

  // Step 5: daily.csv reverts 117 -> 111 (clean recovery!)
  await put('daily.csv', 'n\n111\n');
  const s5 = await readState();
  assert.equal(s5.may.stale, false);
  assert.equal(s5.may.evidenceDependencySig, s1.may.evidenceDependencySig, 'Step 5: clean recovery back to exact 111 sig');
  assert.equal(s5.june.evidenceDependencySig, s1.june.evidenceDependencySig);
  assert.equal(s5.aug.evidenceDependencySig, s1.aug.evidenceDependencySig);
  assert.equal(s5.fp, s1.fp);
  const bind5 = bindInquiryToLayers(s5.layers, web111, { notesText: s5.projection.notesText, projectId: project.id });
  assert.equal(bind5.byClaim.get(s5.may.id)?.title, 'May recommendation (111)');

  // Step 6: Append unrelated trailing HTML comment right at the end of project-notes.md -> 0% FALSE INVALIDATION!
  await put('project-notes.md', ozoneNotes(undefined, '<!-- unrelated trailing reviewer comment -->\n'));
  const s6 = await readState();
  assert.equal(s6.may.evidenceDependencySig, s1.may.evidenceDependencySig, 'Step 6: 0% false invalidation on May');
  assert.equal(s6.june.evidenceDependencySig, s1.june.evidenceDependencySig, 'Step 6: 0% false invalidation on June');
  assert.equal(s6.aug.evidenceDependencySig, s1.aug.evidenceDependencySig, 'Step 6: 0% false invalidation on August');
  assert.equal(s6.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig, 'Step 6: 0% false invalidation on Control (immediately before comment!)');
  assert.equal(s6.projection.checkSig, s1.projection.checkSig, 'Step 6: checkSig MUST NOT change on trailing comment');
  assert.equal(s6.projection.claimsRevisionSig, s1.projection.claimsRevisionSig, 'Step 6: claimsRevisionSig MUST NOT change');
  assert.equal(s6.fp, s1.fp, 'Step 6: projectWorkFingerprint MUST NOT change');
  const bind6 = bindInquiryToLayers(s6.layers, web111, { notesText: s6.projection.notesText, projectId: project.id });
  assert.equal(bind6.byClaim.get(s6.may.id)?.title, 'May recommendation (111)');
  assert.equal(bind6.byClaim.get(s6.ctrl.id)?.title, 'Control (111)');
  assert.equal(bind6.invalidatedClaimIds.size, 0);

  // Step 7: Append unrelated trailing comment section -> still 0% false invalidation!
  await put('project-notes.md', ozoneNotes(undefined, '\n<!-- scratchpad: remember to check units next week -->\n'));
  const s7 = await readState();
  assert.equal(s7.may.evidenceDependencySig, s1.may.evidenceDependencySig);
  assert.equal(s7.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig);
  assert.equal(s7.projection.checkSig, s1.projection.checkSig);
  assert.equal(s7.fp, s1.fp);

  // Step 8: Mutate cited result.csv directly -> invalidates May/June/Aug only, NOT Control!
  await put('result.csv', ozoneTable.replace('24.125', '25.500'));
  const s8 = await readState();
  assert.notEqual(s8.may.evidenceDependencySig, s1.may.evidenceDependencySig);
  assert.notEqual(s8.projection.checkSig, s1.projection.checkSig);
  assert.equal(s8.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig);

  // Step 9: Mutate monthly.R filter -> updates checkOutcomes & citedResourceDigests!
  await put('monthly.R', ozoneCode('daily.csv', '"observed"'));
  const s9 = await readState();
  assert.notEqual(s9.may.evidenceDependencySig, s8.may.evidenceDependencySig);
  assert.equal(s9.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig);

  // Step 10: Restore monthly.R, result.csv, and clean notes -> exact recovery to s1!
  await put('monthly.R', ozoneCode('daily.csv', '"complete"'));
  await put('result.csv', ozoneTable);
  await put('project-notes.md', ozoneNotes());
  const s10 = await readState();
  assert.equal(s10.may.evidenceDependencySig, s1.may.evidenceDependencySig);
  assert.equal(s10.june.evidenceDependencySig, s1.june.evidenceDependencySig);
  assert.equal(s10.aug.evidenceDependencySig, s1.aug.evidenceDependencySig);
  assert.equal(s10.ctrl.evidenceDependencySig, s1.ctrl.evidenceDependencySig);
  assert.equal(s10.fp, s1.fp);
});

test('4. Mid-generation mutation: Late Synthesis Response Guard discards stale in-flight replies on evidence or wording edits', async t => {
  const { dir, root, project, service, put } = await makeTempProject(t, 'late-guard');
  await put('daily.csv', 'n\n111\n');
  await put('result.csv', ozoneTable);
  await put('control.csv', 'group,val\nctrl,12.0\n');
  await put('monthly.R', ozoneCode());
  await put('method.md', 'filter = "complete"\n');
  await put('project-notes.md', ozoneNotes());

  const initialProj = (await service.syncProject(project, {})).projection;
  const mayClaim = initialProj.claims.find(c => c.text.includes('May'));
  let savedCount = 0;
  let storedGraphNotes = null;

  // Case A: `daily.csv` mutates `111 -> 116` mid-generation -> late reply MUST be discarded!
  const synthA = new GraphSynthesizer({
    stateDir: path.join(dir, '.state-a'),
    settingsFile: path.join(dir, '.state-a', 'settings.json'),
    readProjection: p => service.projection(p, {}),
    readGraphNotesContent: async () => storedGraphNotes,
    saveGraphNotesContent: async (_p, buildNext) => {
      savedCount++;
      storedGraphNotes = buildNext(storedGraphNotes);
    },
    config: {
      runner: async () => {
        // Mutate upstream `daily.csv` WHILE the LLM is generating!
        await put('daily.csv', 'n\n116\n');
        return {
          agent: 'SlowSynth',
          model: 'slow-1',
          text: JSON.stringify({
            headline: 'Stale 111 headline',
            nodes: [{
              id: 'n-may', kind: 'finding', scope: 'claim', claimId: mayClaim.id,
              title: 'Stale May at 111', summary: 'Generated before daily.csv mutated to 116.',
              files: ['result.csv'], sources: [],
            }],
            edges: [],
          }),
        };
      },
    },
  });
  t.after(() => synthA.close());

  const statusA = await synthA.synthesize(project, { wait: true, force: true });
  assert.equal(savedCount, 0, 'late reply after mid-flight daily.csv edit MUST NOT be persisted');
  assert.equal(storedGraphNotes, null);
  assert.equal(statusA.discardedStale, true);
  assert.equal(statusA.discardReason, 'evidence-sig-changed');
  assert.equal(statusA.state, 'idle', 'discarded stale run must not poison live state as failed');

  // Case B: `project-notes.md` edits `May -> Mayy` mid-generation -> late reply MUST be discarded!
  await put('daily.csv', 'n\n111\n');
  const synthB = new GraphSynthesizer({
    stateDir: path.join(dir, '.state-b'),
    settingsFile: path.join(dir, '.state-b', 'settings.json'),
    readProjection: p => service.projection(p, {}),
    readGraphNotesContent: async () => storedGraphNotes,
    saveGraphNotesContent: async (_p, buildNext) => {
      savedCount++;
      storedGraphNotes = buildNext(storedGraphNotes);
    },
    config: {
      runner: async () => {
        await put('project-notes.md', ozoneNotes().replace('Finding: May ', 'Finding: Mayy '));
        return {
          agent: 'SlowSynth',
          model: 'slow-1',
          text: JSON.stringify({
            headline: 'Stale May headline',
            nodes: [{
              id: 'n-may', kind: 'finding', scope: 'claim', claimId: mayClaim.id,
              title: 'Stale May', summary: 'Generated before May -> Mayy edit.',
              files: ['result.csv'], sources: [],
            }],
            edges: [],
          }),
        };
      },
    },
  });
  t.after(() => synthB.close());

  const statusB = await synthB.synthesize(project, { wait: true, force: true });
  assert.equal(savedCount, 0, 'late reply after mid-flight May -> Mayy edit MUST NOT be persisted');
  assert.equal(statusB.discardedStale, true);
  assert.ok(['claim-missing', 'selector-changed', 'evidence-sig-changed'].includes(statusB.discardReason));

  // Verify zero graph-notes.json exists on disk after both discarded runs.
  const exists = await fs.access(path.join(root, mapNotesPath)).then(() => true, () => false);
  assert.equal(exists, false);
});

test('5. Plan 2 §08: Pre-generation & pre-delivery common-permission sentinel clipping + immediate cache clearing on revocation/switch', async t => {
  const { dir, project, service, put } = await makeTempProject(t, 'sentinel-clip');
  const SENTINEL_UPSTREAM = 'SENTINEL_UPSTREAM_99142';
  const SENTINEL_CITED = 'SENTINEL_CITED_77318';
  const PUBLIC_MARKER = 'PUBLIC_CONTROL_OK_4401';

  await put('secret_daily.csv', `secret_code,n\n${SENTINEL_UPSTREAM},111\n`);
  await put('private_table.csv', `id,token,val\nP1,${SENTINEL_CITED},99\n`);
  await put('result.csv', ozoneTable);
  await put('public_control.csv', `group,label,val\nctrl,${PUBLIC_MARKER},12.0\n`);
  await put('monthly.R', ozoneCode('secret_daily.csv', '"complete"'));
  await put('method.md', 'filter = "complete"\n');
  await put('project-notes.md', [
    '# Project notes',
    '',
    '## Mixed Access Study',
    '',
    '### Key results',
    `- Finding: Upstream-derived May (${SENTINEL_UPSTREAM}) [check month_key=month-05, n=24, mean_ozone=24.125, unit=ppb, filter=complete] [table](result.csv) [method](method.md) [code](monthly.R).`,
    `- Finding: Direct private note (${SENTINEL_CITED}) [check id=P1, val=99] [table](private_table.csv).`,
    `- Finding: Public control (${PUBLIC_MARKER}) [check group=ctrl, val=12.0] [table](public_control.csv).`,
    '',
  ].join('\n'));

  const fullPolicy = {
    principalId: 'operator',
    grantFingerprint: 'grant-full-v1',
    canReadNotes: true,
    canReadFigures: true,
    allowTableLiterals: true,
    allowDeclarationLiterals: true,
  };
  const restrictedPolicy = {
    principalId: 'agent:guest',
    grantFingerprint: 'grant-restricted-v1',
    deniedPaths: ['secret_daily.csv', 'private_table.csv'],
    canReadNotes: true,
    canReadFigures: false,
    allowTableLiterals: false,
    allowDeclarationLiterals: false,
  };
  const unknownDepPolicy = {
    principalId: 'agent:unverified',
    grantFingerprint: 'grant-unknown-v1',
    canReadPath: (p) => (p === 'public_control.csv' || p === 'project-notes.md' ? 'allow' : 'unknown'),
  };

  // 5a. Common permission intersection checks fail-closed on denied OR unknown dependencies.
  assert.equal(evaluateCommonPermission(restrictedPolicy, { textSource: 'project-notes.md', dependencies: ['result.csv', 'secret_daily.csv'], targets: ['result.csv'] }).allowed, false);
  assert.equal(evaluateCommonPermission(unknownDepPolicy, { textSource: 'project-notes.md', dependencies: ['result.csv'], targets: ['result.csv'] }).allowed, false);
  assert.equal(evaluateCommonPermission(restrictedPolicy, { textSource: 'project-notes.md', dependencies: ['public_control.csv'], targets: ['public_control.csv'] }).allowed, true);

  // 5b. Full-access caller sees all 3 claims (and caches them); restricted caller sees ONLY public control!
  const fullProj = await service.projection(project, { permissionPolicy: fullPolicy });
  assert.equal(fullProj.claims.length, 3);
  const restrictedProj = await service.projection(project, { permissionPolicy: restrictedPolicy });
  assert.equal(restrictedProj.claims.length, 1, 'upstream-restricted AND direct-restricted claims MUST be omitted');
  assert.ok(restrictedProj.claims[0].text.includes(PUBLIC_MARKER));
  assert.equal(restrictedProj.claims[0].consistency?.redacted, true, 'restricted grant redacts table literals even on allowed claims');

  const restrictedProjJson = JSON.stringify(restrictedProj);
  assert.equal(restrictedProjJson.includes(SENTINEL_UPSTREAM), false, 'upstream sentinel MUST NEVER appear in restricted projection');
  assert.equal(restrictedProjJson.includes(SENTINEL_CITED), false, 'cited sentinel MUST NEVER appear in restricted projection');
  assert.equal(restrictedProjJson.includes('secret_daily.csv'), false, 'restricted upstream path MUST NOT leak');
  assert.equal(restrictedProjJson.includes('private_table.csv'), false, 'restricted cited path MUST NOT leak');

  // Unknown-dependency caller ALSO fails closed!
  const unknownProj = await service.projection(project, { permissionPolicy: unknownDepPolicy });
  assert.equal(unknownProj.claims.length, 1);
  assert.equal(JSON.stringify(unknownProj).includes(SENTINEL_UPSTREAM), false);
  assert.equal(JSON.stringify(unknownProj).includes(SENTINEL_CITED), false);

  // 5c. `service.read` (overview, support, search) and `service.digest` NEVER leak sentinels or derived summaries!
  const upstreamClaimId = fullProj.claims.find(c => c.text.includes(SENTINEL_UPSTREAM)).id;
  const supportDenied = await service.read(project, { mode: 'support', claimId: upstreamClaimId }, { permissionPolicy: restrictedPolicy });
  assert.equal(supportDenied.found, false);
  assert.equal(supportDenied.claim, null);
  assert.equal(supportDenied.clipped, true);
  assert.equal(JSON.stringify(supportDenied).includes(SENTINEL_UPSTREAM), false);

  const overviewDenied = await service.read(project, { mode: 'overview' }, { permissionPolicy: restrictedPolicy });
  const searchBroad = await service.read(project, { mode: 'search', query: 'Finding' }, { permissionPolicy: restrictedPolicy });
  const searchProbe = await service.read(project, { mode: 'search', query: SENTINEL_UPSTREAM }, { permissionPolicy: restrictedPolicy });
  const digestDenied = await service.digest(project, 400, { permissionPolicy: restrictedPolicy });
  assert.equal(searchProbe.hits.length, 0, 'restricted sentinel search must return 0 hits');
  assert.equal(searchProbe.totalHits, 0, 'restricted sentinel search must not leak existence via totalHits');
  for (const payload of [overviewDenied, searchBroad, digestDenied]) {
    const str = JSON.stringify(payload);
    assert.equal(str.includes(SENTINEL_UPSTREAM), false);
    assert.equal(str.includes(SENTINEL_CITED), false);
  }

  // 5d. Pre-generation LLM prompt clipping: sentinel NEVER enters `buildEvidencePacket` OR `GraphSynthesizer` prompt!
  const fullLayers = await buildLayersFromProjection(project, fullProj);
  const packet = await buildEvidencePacket(project, fullProj, fullLayers, graphSynthesisLimits, restrictedPolicy);
  assert.equal(packet.includes(SENTINEL_UPSTREAM), false, 'pre-generation prompt MUST NOT contain upstream sentinel');
  assert.equal(packet.includes(SENTINEL_CITED), false, 'pre-generation prompt MUST NOT contain cited sentinel');
  assert.equal(packet.includes('secret_daily.csv'), false);
  assert.equal(packet.includes('private_table.csv'), false);
  assert.equal(packet.includes(PUBLIC_MARKER), true, 'permitted public control evidence stays in prompt');

  let capturedPrompt = '';
  let storedNotes = null;
  let activePolicy = restrictedPolicy;
  const synth = new GraphSynthesizer({
    stateDir: path.join(dir, '.state-clip'),
    settingsFile: path.join(dir, '.state-clip', 'settings.json'),
    readProjection: p => service.projection(p, { permissionPolicy: fullPolicy }),
    readGraphNotesContent: async () => storedNotes,
    saveGraphNotesContent: async (_p, buildNext) => { storedNotes = buildNext(storedNotes); },
    resolvePermissionPolicy: () => activePolicy,
    config: {
      runner: async ({ prompt }) => {
        capturedPrompt = prompt;
        const pubClaim = fullProj.claims.find(c => c.text.includes(PUBLIC_MARKER));
        return {
          agent: 'ClippedSynth',
          model: 'm1',
          text: JSON.stringify({
            headline: `Public control verified (${PUBLIC_MARKER})`,
            nodes: [{
              id: 'n-pub', kind: 'finding', scope: 'claim', claimId: pubClaim.id,
              title: `Public control ${PUBLIC_MARKER}`, summary: 'Control stays flat at 12.0.',
              files: ['public_control.csv'], sources: [],
            }],
            edges: [],
          }),
        };
      },
    },
  });
  t.after(() => synth.close());

  const synthRes = await synth.synthesize(project, { wait: true, force: true, policy: restrictedPolicy });
  assert.equal(synthRes.state, 'ready');
  assert.equal(capturedPrompt.includes(SENTINEL_UPSTREAM), false);
  assert.equal(capturedPrompt.includes(SENTINEL_CITED), false);
  assert.equal(capturedPrompt.includes(PUBLIC_MARKER), true);

  // 5e. Pre-delivery `bindInquiryToLayers` clipping on a full-privilege InquiryWeb:
  const fullWeb = {
    version: projectWorkFingerprint(fullLayers, fullProj.claimDependencySigs),
    headline: `Global headline mentioning ${SENTINEL_UPSTREAM}`,
    agent: 'FullSynth',
    model: 'm1',
    at: new Date().toISOString(),
    principalFingerprint: fullPolicy.grantFingerprint,
    claimDependencySigs: { ...fullProj.claimDependencySigs },
    nodes: [
      { id: 'n-up', kind: 'finding', scope: 'claim', claimId: upstreamClaimId, title: `Derived from ${SENTINEL_UPSTREAM}`, summary: 'Derived from secret_daily.csv via monthly.R -> result.csv.', files: ['result.csv'], sources: [] },
      { id: 'n-pub', kind: 'finding', scope: 'claim', claimId: fullProj.claims.find(c => c.text.includes(PUBLIC_MARKER)).id, title: `Public ${PUBLIC_MARKER}`, summary: 'Control stays flat.', files: ['public_control.csv'], sources: [] },
    ],
    edges: [{ from: 'n-up', to: 'n-pub', relation: 'supports', label: 'contrast' }],
  };
  const clippedBind = bindInquiryToLayers(fullLayers, fullWeb, {
    notesText: fullProj.notesText,
    projectId: project.id,
    scriptAst: new Map(Object.entries(fullProj.scriptAst)),
    policy: restrictedPolicy,
  });
  assert.equal(clippedBind.clippedCount, 1);
  assert.equal(clippedBind.byClaim.has(upstreamClaimId), false);
  assert.equal(clippedBind.byClaim.size, 1);
  const clippedBindJson = JSON.stringify({
    headline: clippedBind.headline,
    byClaim: [...clippedBind.byClaim.entries()],
    abstained: clippedBind.abstained,
    pivots: clippedBind.pivots,
  });
  assert.equal(clippedBindJson.includes(SENTINEL_UPSTREAM), false, 'clipped node text & full headline MUST NEVER appear in bound output');
  assert.equal(clippedBindJson.includes(PUBLIC_MARKER), true);

  // 5f. Revocation / principal switch clears cached projections, synthesizer state, AND browser grant fingerprint immediately!
  const cachedBeforeRevoke = await service.projection(project, { permissionPolicy: { ...fullPolicy, principalId: 'agent:mutable', grantFingerprint: 'ep-1' } });
  assert.equal(cachedBeforeRevoke.claims.length, 3);
  // Revoke access under the same principalId with a new grantFingerprint -> cache MUST clear immediately!
  const afterRevoke = await service.projection(project, {
    permissionPolicy: { ...restrictedPolicy, principalId: 'agent:mutable', grantFingerprint: 'ep-2-revoked' },
  });
  assert.equal(afterRevoke.claims.length, 1);
  assert.equal(JSON.stringify(afterRevoke).includes(SENTINEL_UPSTREAM), false);

  // Switch active synthesizer policy to revoked principal -> cached ready status immediately invalidated!
  activePolicy = { ...restrictedPolicy, principalId: 'agent:guest', grantFingerprint: 'grant-revoked-v2', deniedPaths: ['secret_daily.csv', 'private_table.csv', 'public_control.csv'] };
  const statusAfterRevoke = await synth.status(project, activePolicy);
  assert.equal(statusAfterRevoke.synthesizedFingerprint, null, 'revoked principal must NOT see prior principal synthesized web');
  assert.notEqual(statusAfterRevoke.state, 'ready');

  // Browser grant fingerprint changes immediately when any capability is revoked or principal switches!
  const fpFullBrowser = computeBrowserGrantFingerprint({
    project: { id: project.id },
    catalog: { operations: [{ method: 'project.graph.read', authorized: true, state: 'available' }, { method: 'figure.read', authorized: true, state: 'available' }] },
    principal: 'browser:local',
  });
  const fpRevokedBrowser = computeBrowserGrantFingerprint({
    project: { id: project.id },
    catalog: { operations: [{ method: 'project.graph.read', authorized: true, state: 'available' }, { method: 'figure.read', authorized: false, state: 'available' }] },
    principal: 'browser:local',
  });
  const fpSwitchedPrincipal = computeBrowserGrantFingerprint({
    project: { id: project.id },
    catalog: { operations: [{ method: 'project.graph.read', authorized: true, state: 'available' }, { method: 'figure.read', authorized: true, state: 'available' }] },
    principal: 'agent:guest',
  });
  assert.notEqual(fpFullBrowser, fpRevokedBrowser);
  assert.notEqual(fpFullBrowser, fpSwitchedPrincipal);
});
