import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { notesMeaning } from '../dist/notes-meaning.js';
import { decimal, proposeNoteUpdate } from '../dist/note-update.js';
import { buildWorkGraph, foldVersions } from '../dist/work-graph.js';
import { buildWorkLayers } from '../dist/work-layers.js';
import {
  computeAnchorHash,
  computeClaimId,
  computeLegacyAnchorHash,
  computeLegacyClaimId,
  computeLegacySubstantiveSig,
  computeSubstantiveSig,
  resolveClaimSelector,
} from '../dist/graph/hash.js';
import { ClaimsLedgerStore, alignClaimLedger } from '../dist/graph/claims-ledger.js';
import { deriveNotesLedger, reconcileNotesLedger } from '../dist/graph/notes-ledger.js';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const makeTable = (rows, entityKey = null) => ({
  rows,
  columns: Object.keys(rows[0]).map((name) => ({ name })),
  total: rows.length,
  offset: 0,
  more: false,
  entityKey,
});

function buildSimpleLayers(notesText, { projectId, notesRevision, turns = [], files = [], traces, claimIds, selectors } = {}) {
  const root = '/work/wp06-test';
  const kindOf = (p) => /\.csv$/i.test(p) ? 'results' : /\.R$/i.test(p) ? 'code' : /\.md$/i.test(p) ? 'notes' : null;
  const graph = foldVersions(buildWorkGraph({ turns, files, project: { root }, kindOf, now: 10_000 }));
  const meanings = notesMeaning(notesText, { projectId, notesRevision });
  return buildWorkLayers({
    turns,
    graph,
    project: { root },
    projectId,
    notesRevision,
    meanings,
    traces,
    claimIds,
    selectors,
    projectFiles: files,
    now: 10_000,
  });
}

test('1. Project-scoped unique claimId & anchorHash prevent cross-project collisions on identical June notes', () => {
  const juneNotes = [
    '# Project notes',
    '',
    '## Ozone',
    '',
    '### Key results',
    '- Finding: June [check month_key=month-06, n=9, mean_ozone=29.444444, unit=ppb, filter=complete] [table](result.csv).',
  ].join('\n');

  const mAlpha = notesMeaning(juneNotes, { projectId: 'project-alpha', notesRevision: 'rev-1' });
  const mBeta = notesMeaning(juneNotes, { projectId: 'project-beta', notesRevision: 'rev-1' });
  const sAlpha = mAlpha[0].statements[0];
  const sBeta = mBeta[0].statements[0];

  assert.notEqual(sAlpha.anchorHash, sBeta.anchorHash, 'distinct projects must produce distinct anchorHashes');
  assert.equal(sAlpha.selector.projectId, 'project-alpha');
  assert.equal(sBeta.selector.projectId, 'project-beta');
  assert.equal(sAlpha.selector.notesRevision, 'rev-1');

  const rAlpha = reconcileNotesLedger({
    projectId: 'project-alpha',
    notesRevision: 'rev-1',
    notesText: juneNotes,
    notesModifiedAt: 5000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 4000,
    makersByPath: new Map(),
    now: 5000,
  });
  const rBeta = reconcileNotesLedger({
    projectId: 'project-beta',
    notesRevision: 'rev-1',
    notesText: juneNotes,
    notesModifiedAt: 5000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 4000,
    makersByPath: new Map(),
    now: 5000,
  });

  const idAlpha = [...rAlpha.claimIds.values()][0];
  const idBeta = [...rBeta.claimIds.values()][0];
  assert.notEqual(idAlpha, idBeta, 'identical June notes across independent projects must NEVER collide on claimId');

  const lAlpha = buildSimpleLayers(juneNotes, { projectId: 'project-alpha', notesRevision: 'rev-1' });
  const lBeta = buildSimpleLayers(juneNotes, { projectId: 'project-beta', notesRevision: 'rev-1' });
  assert.notEqual(lAlpha.claims[0].id, lBeta.claims[0].id);
  assert.equal(lAlpha.claims[0].selector.projectId, 'project-alpha');
  assert.equal(lBeta.claims[0].selector.projectId, 'project-beta');

  // Backward compatibility when projectId is omitted.
  const unscopedAnchor = computeAnchorHash('notes:Ozone', 'finding', sAlpha.text, ['result.csv'], 0);
  const unscopedId = computeClaimId('l:notes:Ozone', unscopedAnchor);
  assert.match(unscopedId, /^c:l:notes:Ozone:[0-9a-f]{8}$/);
});

test('2. May -> Mayy edit does not misbind; duplicate identical lines and draft divergence mark ambiguous: true', () => {
  const savedNotes = [
    '# Project notes',
    '',
    '## Ozone',
    '',
    '### Key results',
    '- Finding: May [check month_key=month-05, n=24, mean_ozone=24.125] [table](result.csv).',
    '- Finding: June [check month_key=month-06, n=9, mean_ozone=29.444444] [table](result.csv).',
  ].join('\n');

  const savedRec = deriveNotesLedger({
    projectId: 'proj-ozone',
    notesRevision: 'rev-saved',
    notesText: savedNotes,
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 900,
    makersByPath: new Map(),
    now: 1000,
  }, []);

  const [savedMayStmt, savedJuneStmt] = savedRec.meanings[0].statements;
  const maySelector = savedRec.selectors.get(savedMayStmt);
  const juneSelector = savedRec.selectors.get(savedJuneStmt);
  const savedMayId = savedRec.claimIds.get(savedMayStmt);
  const savedJuneId = savedRec.claimIds.get(savedJuneStmt);

  // Unsaved draft edits "May" -> "Mayy":
  const draftNotes = savedNotes.replace('Finding: May ', 'Finding: Mayy ');

  // 2a. Cross-process ClaimSelector resolution refuses to misbind saved May onto Mayy or June.
  const mayRes = resolveClaimSelector(draftNotes, maySelector);
  assert.equal(mayRes.matched, false);
  assert.equal(mayRes.ambiguous, true);
  assert.equal(mayRes.reason, 'quote-not-found');
  assert.equal(mayRes.line, null);

  // June selector still resolves uniquely when revision matches (and rejects when revision diverged).
  const juneRes = resolveClaimSelector(draftNotes, juneSelector);
  assert.equal(juneRes.matched, true);
  assert.equal(juneRes.ambiguous, false);
  assert.equal(juneRes.line, 6);

  const juneRevMismatch = resolveClaimSelector(draftNotes, juneSelector, { notesRevision: 'rev-draft-2' });
  assert.equal(juneRevMismatch.matched, false);
  assert.equal(juneRevMismatch.ambiguous, true);
  assert.equal(juneRevMismatch.reason, 'revision-mismatch');

  // 2b. alignClaimLedger with diverged draft marks Mayy as ambiguous and does NOT force 1-to-1 binding.
  const draftMeanings = notesMeaning(draftNotes, { projectId: 'proj-ozone', notesRevision: 'rev-draft' });
  const draftAlign = alignClaimLedger({
    meanings: draftMeanings,
    existingRows: savedRec.upserts,
    projectId: 'proj-ozone',
    notesRevision: 'rev-draft',
    savedNotesText: savedNotes,
    notesText: draftNotes,
  });
  const [draftMayyStmt, draftJuneStmt] = draftMeanings[0].statements;
  assert.equal(draftAlign.entries.get(draftMayyStmt).ambiguous, true);
  assert.equal(draftAlign.entries.get(draftMayyStmt).existing, null, 'diverged draft must not force 1-to-1 ledger binding');
  assert.equal(draftAlign.selectors.get(draftMayyStmt).ambiguous, true);
  assert.equal(draftAlign.entries.get(draftJuneStmt).ambiguous, false);
  assert.equal(draftAlign.claimIds.get(draftJuneStmt), savedJuneId, 'unchanged June stays bound 1-to-1');

  // 2c. Committed edit changing May -> Mayy (same month-05 key) never misbinds to June,
  //     and replacing May (month-05) with July (month-07) never steals May's claimId!
  const committedMayy = deriveNotesLedger({
    projectId: 'proj-ozone',
    notesText: draftNotes,
    notesModifiedAt: 2000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 900,
    makersByPath: new Map(),
    now: 2000,
  }, savedRec.upserts);
  const [cMayy, cJune] = committedMayy.meanings[0].statements;
  assert.equal(committedMayy.claimIds.get(cJune), savedJuneId);
  assert.notEqual(committedMayy.claimIds.get(cMayy), savedJuneId, 'Mayy must NEVER misbind to June');

  const julyNotes = savedNotes.replace(
    '- Finding: May [check month_key=month-05, n=24, mean_ozone=24.125] [table](result.csv).',
    '- Finding: July [check month_key=month-07, n=18, mean_ozone=41.5] [table](result.csv).',
  );
  const julyRec = deriveNotesLedger({
    projectId: 'proj-ozone',
    notesText: julyNotes,
    notesModifiedAt: 3000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 900,
    makersByPath: new Map(),
    now: 3000,
  }, savedRec.upserts);
  const [julyStmt, juneAfterJuly] = julyRec.meanings[0].statements;
  assert.notEqual(julyRec.claimIds.get(julyStmt), savedMayId, 'month-07 must never steal month-05 claimId via fuzzy match');
  assert.equal(julyRec.claimIds.get(juneAfterJuly), savedJuneId);

  // 2d. Duplicate identical lines without disambiguating context mark ambiguous: true.
  const dupNotes = [
    '# Project notes',
    '',
    '## Replicates',
    '',
    '### Key results',
    '- Rate increased by 10% ([result.csv](result.csv)).',
    '- Rate increased by 10% ([result.csv](result.csv)).',
  ].join('\n');
  const dupLayers = buildSimpleLayers(dupNotes, { projectId: 'proj-dup' });
  assert.equal(dupLayers.claims.length, 2);
  assert.equal(dupLayers.claims[0].ambiguous, true);
  assert.equal(dupLayers.claims[1].ambiguous, true);
  assert.equal(dupLayers.claims[0].selector.ambiguous, true);
  assert.equal(dupLayers.claims[1].selector.ambiguous, true);
  assert.equal(resolveClaimSelector(dupNotes, dupLayers.claims[0].selector).matched, false);
  assert.equal(resolveClaimSelector(dupNotes, dupLayers.claims[0].selector).ambiguous, true);

  // 2e. Duplicate quotes with DISTINCT surrounding context disambiguate cleanly.
  const distinctCtxNotes = [
    '# Project notes',
    '',
    '## Replicates',
    '',
    '### Key results',
    '- Cohort A baseline check completed.',
    '- Rate increased by 10% ([result.csv](result.csv)).',
    '- Cohort A summary archived.',
    '- Cohort B sensitivity check completed.',
    '- Rate increased by 10% ([result.csv](result.csv)).',
    '- Cohort B summary archived.',
  ].join('\n');
  const ctxLayers = buildSimpleLayers(distinctCtxNotes, { projectId: 'proj-ctx' });
  const rateClaims = ctxLayers.claims.filter((c) => c.text.includes('Rate increased'));
  assert.equal(rateClaims.length, 2);
  assert.equal(rateClaims[0].ambiguous, undefined);
  assert.equal(rateClaims[1].ambiguous, undefined);
  assert.equal(rateClaims[0].selector.occurrenceIndex, 0);
  assert.equal(rateClaims[1].selector.occurrenceIndex, 1);
  assert.equal(resolveClaimSelector(distinctCtxNotes, rateClaims[0].selector).line, 6);
  assert.equal(resolveClaimSelector(distinctCtxNotes, rateClaims[1].selector).line, 9);
});

test('3. Month 05 vs Month 06 reorder does NOT swap or collide anchorHash (numeric-label fix)', () => {
  const order1 = [
    '## Ozone',
    '### Key results',
    '- Finding: Month 05 n=24 mean=24.125 [table](result.csv).',
    '- Finding: Month 06 n=9 mean=29.444444 [table](result.csv).',
    '',
  ].join('\n');
  const order2 = [
    '## Ozone',
    '### Key results',
    '- Finding: Month 06 n=9 mean=29.444444 [table](result.csv).',
    '- Finding: Month 05 n=24 mean=24.125 [table](result.csv).',
    '',
  ].join('\n');
  const order1UpdatedValues = [
    '## Ozone',
    '### Key results',
    '- Finding: Month 05 n=26 mean=23.615385 [table](result.csv).',
    '- Finding: Month 06 n=9 mean=29.444444 [table](result.csv).',
    '',
  ].join('\n');

  const p1 = notesMeaning(order1, { projectId: 'p-ozone' })[0].statements;
  const p2 = notesMeaning(order2, { projectId: 'p-ozone' })[0].statements;
  const p3 = notesMeaning(order1UpdatedValues, { projectId: 'p-ozone' })[0].statements;

  const m05_o1 = p1.find((s) => s.text.includes('Month 05')).anchorHash;
  const m06_o1 = p1.find((s) => s.text.includes('Month 06')).anchorHash;
  const m05_o2 = p2.find((s) => s.text.includes('Month 05')).anchorHash;
  const m06_o2 = p2.find((s) => s.text.includes('Month 06')).anchorHash;
  const m05_updated = p3.find((s) => s.text.includes('Month 05')).anchorHash;

  assert.notEqual(m05_o1, m06_o1, 'Month 05 and Month 06 must have distinct anchorHashes');
  assert.equal(m05_o2, m05_o1, 'reordering must preserve Month 05 anchorHash (no swap!)');
  assert.equal(m06_o2, m06_o1, 'reordering must preserve Month 06 anchorHash (no swap!)');
  assert.equal(m05_updated, m05_o1, 'quantitative value tweak on Month 05 preserves its anchorHash');

  // Alphanumeric sample IDs (PDAC_120 vs PDAC_121) also stay strictly distinct on reorder.
  const pdac1 = '## PDAC\n### Key results\n- Sample PDAC_120 score = 0.058 ([pdac.csv](pdac.csv)).\n- Sample PDAC_121 score = 0.091 ([pdac.csv](pdac.csv)).\n';
  const pdac2 = '## PDAC\n### Key results\n- Sample PDAC_121 score = 0.091 ([pdac.csv](pdac.csv)).\n- Sample PDAC_120 score = 0.058 ([pdac.csv](pdac.csv)).\n';
  const a1 = notesMeaning(pdac1)[0].statements;
  const a2 = notesMeaning(pdac2)[0].statements;
  assert.equal(a1.find((s) => s.text.includes('PDAC_120')).anchorHash, a2.find((s) => s.text.includes('PDAC_120')).anchorHash);
  assert.equal(a1.find((s) => s.text.includes('PDAC_121')).anchorHash, a2.find((s) => s.text.includes('PDAC_121')).anchorHash);
  assert.notEqual(a1[0].anchorHash, a1[1].anchorHash);
});

test('4. Three-layer citation separation: section Files background changes never stale uncited findings', () => {
  const notes = [
    '# Project notes',
    '',
    '## Differential analysis',
    '',
    '### Data & method',
    '- Raw input matrix [data/counts.csv](data/counts.csv).',
    '',
    '### Key results',
    '- Primary gene set is significant [check gene=TP53, log2fc=1.84, filter=observed] [results/de.csv](results/de.csv) [method.md](method.md) [run.R](run.R).',
    '- Qualitative morphology trend is consistent across replicates.',
    '- Cohort QC check [check @rows=48, @col(exocrine).nonzero>0, @param(filter)=observed] [results/de.csv](results/de.csv) [run.R](run.R).',
    '',
    '### Files',
    '- [results/de.csv](results/de.csv) — differential expression summary',
    '- [results/aux_qc.csv](results/aux_qc.csv) — auxiliary background QC log',
  ].join('\n');

  const knownFiles = new Set(['data/counts.csv', 'results/de.csv', 'results/aux_qc.csv', 'method.md', 'run.R', 'project-notes.md']);
  const hashesV1 = new Map([
    ['data/counts.csv', sha256('counts-v1')],
    ['results/de.csv', sha256('de-v1')],
    ['results/aux_qc.csv', sha256('aux-v1')],
    ['method.md', sha256('method-v1')],
    ['run.R', sha256('run-v1')],
  ]);

  const v1 = deriveNotesLedger({
    projectId: 'proj-3layer',
    strictCitedPaths: true,
    notesText: notes,
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 900,
    contentHashOf: (p) => hashesV1.get(p) ?? null,
    knownFiles,
    makersByPath: new Map(),
    now: 1000,
  }, []);

  // Mutate BOTH `results/aux_qc.csv` (from ### Files) AND `data/counts.csv` (from ### Data & method),
  // leaving `results/de.csv` unchanged.
  const hashesV2 = new Map(hashesV1);
  hashesV2.set('results/aux_qc.csv', sha256('aux-v2-mutated'));
  hashesV2.set('data/counts.csv', sha256('counts-v2-mutated'));

  const v2 = deriveNotesLedger({
    projectId: 'proj-3layer',
    strictCitedPaths: true,
    notesText: notes,
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: (p) => (p === 'results/aux_qc.csv' || p === 'data/counts.csv' ? 5000 : 900),
    contentHashOf: (p) => hashesV2.get(p) ?? null,
    knownFiles,
    makersByPath: new Map(),
    now: 5000,
  }, v1.upserts);

  const layers = buildSimpleLayers(notes, {
    projectId: 'proj-3layer',
    traces: v2.traces,
    claimIds: v2.claimIds,
    selectors: v2.selectors,
  });
  // Rebuild from reconciled meanings so traces & claimIds align by object identity.
  const graph = foldVersions(buildWorkGraph({
    turns: [],
    files: [...knownFiles].map((p) => ({ path: p, bytes: 10, category: null })),
    project: { root: '/work/wp06-test' },
    kindOf: () => null,
    now: 5000,
  }));
  const reconciledLayers = buildWorkLayers({
    turns: [],
    graph,
    project: { root: '/work/wp06-test' },
    projectId: 'proj-3layer',
    meanings: v2.meanings,
    traces: v2.traces,
    claimIds: v2.claimIds,
    selectors: v2.selectors,
    now: 5000,
  });
  assert.equal(layers.claims.length, 3);
  assert.equal(reconciledLayers.claims.length, 3);

  const [fCited, fUncited, fScoped] = reconciledLayers.claims;
  // Layer 1: sectionContextPaths holds background Data & method + Files paths
  assert.deepEqual(fUncited.sectionContextPaths, ['data/counts.csv', 'results/de.csv', 'results/aux_qc.csv']);
  // Layer 2: citedPaths & paths hold strictly inline citations
  assert.deepEqual(fCited.citedPaths, ['results/de.csv', 'method.md', 'run.R']);
  assert.deepEqual(fCited.paths, ['results/de.csv', 'method.md', 'run.R']);
  assert.deepEqual(fUncited.citedPaths, []);
  assert.deepEqual(fUncited.paths, []);
  // Layer 3: checkedTargets holds structured [check ...] resource, row key & scoped assertions
  assert.equal(fCited.checkedTargets.length, 1);
  assert.equal(fCited.checkedTargets[0].path, 'results/de.csv');
  assert.deepEqual(fCited.checkedTargets[0].declarationPaths, ['method.md', 'run.R']);
  assert.equal(fCited.checkedTargets[0].keyColumn, 'gene');
  assert.equal(fCited.checkedTargets[0].keyValue, 'TP53');
  assert.deepEqual(fCited.checkedTargets[0].fields, ['log2fc', 'filter']);
  assert.deepEqual(fUncited.checkedTargets, []);
  assert.equal(fScoped.checkedTargets[0].path, 'results/de.csv');
  assert.deepEqual(fScoped.checkedTargets[0].assertions.map((a) => `${a.scope}:${a.target}${a.operator}${a.expected}`), [
    'rows:@rows=48',
    'col:exocrine.nonzero>0',
    'param:filter=observed',
  ]);

  // Changing ### Files `results/aux_qc.csv` (and ### Data & method with strictCitedPaths) must NOT stale fCited or fUncited!
  assert.equal(fCited.trace.files.some((f) => f.later), false);
  assert.equal(fUncited.trace.files.some((f) => f.later), false);

  // Work-line clustering STILL uses sectionContextPaths (results/aux_qc.csv) to attach unbound conversations!
  const unboundTurn = [{
    conversationId: 'c-aux-work',
    conversationTitle: 'Aux QC refresh',
    agent: 'Claude Code',
    turn: {
      id: 't1',
      by: 'local',
      text: 'Update aux_qc.csv',
      sentAt: '2026-12-01T10:00:00Z',
      startedAt: '2026-12-01T10:00:00Z',
      endedAt: '2026-12-01T10:00:05Z',
      state: 'completed',
      steps: [{ kind: 'tool', id: 's1', tool: 'Write', at: '2026-12-01T10:00:02Z', detail: '/work/wp06-test/results/aux_qc.csv', outcome: 'returned' }],
    },
  }];
  const clusterGraph = foldVersions(buildWorkGraph({
    turns: unboundTurn,
    files: [...knownFiles].map((p) => ({ path: p, bytes: 10, category: null })),
    project: { root: '/work/wp06-test' },
    kindOf: () => null,
    now: 5000,
  }));
  const clustered = buildWorkLayers({
    turns: unboundTurn,
    graph: clusterGraph,
    project: { root: '/work/wp06-test' },
    projectId: 'proj-3layer',
    meanings: v2.meanings,
    traces: v2.traces,
    claimIds: v2.claimIds,
    selectors: v2.selectors,
    now: 5000,
  });
  const sectionLine = clustered.nodes.get('l:notes:Differential analysis');
  assert.ok(sectionLine?.conversations?.includes('c-aux-work'), 'sectionContextPaths must still drive work-line clustering');

  // Even with default (non-strict) options, changing a ### Files background file NEVER stales uncited findings!
  const v1Default = deriveNotesLedger({
    projectId: 'proj-3layer-def',
    notesText: notes.replace('### Data & method\n- Raw input matrix [data/counts.csv](data/counts.csv).\n\n', ''),
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 900,
    contentHashOf: (p) => hashesV1.get(p) ?? null,
    knownFiles,
    makersByPath: new Map(),
    now: 1000,
  }, []);
  const v2Default = deriveNotesLedger({
    projectId: 'proj-3layer-def',
    notesText: notes.replace('### Data & method\n- Raw input matrix [data/counts.csv](data/counts.csv).\n\n', ''),
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: (p) => (p === 'results/aux_qc.csv' ? 5000 : 900),
    contentHashOf: (p) => hashesV2.get(p) ?? null,
    knownFiles,
    makersByPath: new Map(),
    now: 5000,
  }, v1Default.upserts);
  const uncitedStmtDef = v2Default.meanings[0].statements.find((s) => s.text.includes('Qualitative morphology'));
  assert.deepEqual(uncitedStmtDef.citedPaths, []);
  assert.equal(v2Default.traces.get(uncitedStmtDef).files.length, 0, '### Files changes must NEVER trigger stale on uncited findings');
});

test('5. Choice primary & nested alternatives retain independent citedPaths/links with zero cross-leakage', () => {
  const notes = [
    '# Project notes',
    '',
    '## Model selection',
    '',
    '### Choices',
    '- Primary paired model chosen ([results_paired.csv](results_paired.csv)).',
    '  - Alternative: pooled cross-sectional model ([results_all.csv](results_all.csv)).',
    '  - Alternative: outlier-trimmed model ([results_trimmed.csv](results_trimmed.csv)).',
  ].join('\n');

  const hashes = new Map([
    ['results_paired.csv', sha256('paired-v1')],
    ['results_all.csv', sha256('all-v1')],
    ['results_trimmed.csv', sha256('trimmed-v1')],
  ]);
  const v1 = deriveNotesLedger({
    projectId: 'proj-choice-links',
    notesText: notes,
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 900,
    contentHashOf: (p) => hashes.get(p) ?? null,
    knownFiles: new Set([...hashes.keys(), 'project-notes.md']),
    makersByPath: new Map(),
    now: 1000,
  }, []);

  // Mutate rejected alternative file `results_all.csv`: primary Choice MUST stay fresh!
  const hashesAfterAltEdit = new Map(hashes);
  hashesAfterAltEdit.set('results_all.csv', sha256('all-v2'));
  const v2 = deriveNotesLedger({
    projectId: 'proj-choice-links',
    notesText: notes,
    notesModifiedAt: 1000,
    versions: [],
    keptOf: () => [],
    changedAt: (p) => (p === 'results_all.csv' ? 5000 : 900),
    contentHashOf: (p) => hashesAfterAltEdit.get(p) ?? null,
    knownFiles: new Set([...hashes.keys(), 'project-notes.md']),
    makersByPath: new Map(),
    now: 5000,
  }, v1.upserts);

  const graph = foldVersions(buildWorkGraph({ turns: [], files: [], project: { root: '/work/c' }, kindOf: () => null, now: 5000 }));
  const layers = buildWorkLayers({
    turns: [],
    graph,
    project: { root: '/work/c' },
    projectId: 'proj-choice-links',
    meanings: v2.meanings,
    traces: v2.traces,
    claimIds: v2.claimIds,
    selectors: v2.selectors,
    now: 5000,
  });

  const choice = layers.claims[0];
  assert.deepEqual(choice.paths, ['results_paired.csv']);
  assert.deepEqual(choice.citedPaths, ['results_paired.csv']);
  assert.equal(choice.alternatives.length, 2);
  assert.deepEqual(choice.alternatives[0].links, ['results_all.csv']);
  assert.deepEqual(choice.alternatives[0].citedPaths, ['results_all.csv']);
  assert.deepEqual(choice.alternatives[1].links, ['results_trimmed.csv']);
  assert.deepEqual(choice.alternatives[1].citedPaths, ['results_trimmed.csv']);
  assert.deepEqual(choice.statement.alternatives[0].citedPaths, ['results_all.csv']);
  assert.deepEqual(choice.statement.alternatives[1].citedPaths, ['results_trimmed.csv']);
  assert.equal(choice.trace.files.some((f) => f.later), false, 'editing rejected alternative file must not stale active primary Choice');
});

test('6. E2 save-as-new-table Choice supersession propagates choice-superseded while keeping QC intact', () => {
  const e2Notes = [
    '# Project notes',
    '',
    '## Cross-sectional analysis',
    '<!-- rho:session s-cross-sectional -->',
    '',
    '### Analysis choices',
    '- Chose cross-sectional pooled model across all 60 subjects ([results_all.csv](results_all.csv)).',
    '  - Alternative: paired within-subject model ([results_paired.csv](results_paired.csv)).',
    '',
    '### Key results',
    '- Finding: Cross-sectional treatment effect is positive [check contrast=treat_vs_ctrl, beta=0.842, p_val=0.0031] [results_all.csv](results_all.csv).',
    '- Finding: Overall responder rate is 62.5% across 60 subjects in [results_all.csv](results_all.csv).',
    '',
    '## Quality control',
    '<!-- rho:session s-qc -->',
    '',
    '### Key results',
    '- Finding: Sample alignment QC passed for 60/60 samples [check metric=mapping_rate, median=96.4, passed=60] [qc_summary.csv](qc_summary.csv).',
    '',
    '## Paired reanalysis pivot',
    '<!-- rho:session s-paired -->',
    '',
    '### Analysis choices',
    '- Switched cohort design to paired within-subject model (`~ subject + treatment`) saved in [results_paired.csv](results_paired.csv), superseding the cross-sectional pooled choice in [results_all.csv](results_all.csv).',
    '  - Alternative: cross-sectional pooled model in [results_all.csv](results_all.csv) (confounded by inter-subject baseline variance).',
    '- [deferred] Sensitivity check with random-slope mixed model ([results_mixed.csv](results_mixed.csv)).',
    '',
    '### Key results',
    '- Finding: Paired within-subject treatment effect drops to non-significant [check contrast=treat_vs_ctrl, beta=0.214, p_val=0.287] [results_paired.csv](results_paired.csv).',
  ].join('\n');

  const hashes = new Map([
    ['results_all.csv', sha256('all-unchanged')],
    ['qc_summary.csv', sha256('qc-unchanged')],
    ['results_paired.csv', sha256('paired-new')],
  ]);
  const rec = deriveNotesLedger({
    projectId: 'proj-e2',
    notesText: e2Notes,
    notesModifiedAt: 2000,
    versions: [],
    keptOf: () => [],
    changedAt: () => 1000,
    contentHashOf: (p) => hashes.get(p) ?? null,
    knownFiles: new Set([...hashes.keys(), 'project-notes.md']),
    makersByPath: new Map(),
    now: 2000,
  }, []);

  const graph = foldVersions(buildWorkGraph({ turns: [], files: [], project: { root: '/work/e2' }, kindOf: () => null, now: 2000 }));
  const layers = buildWorkLayers({
    turns: [],
    graph,
    project: { root: '/work/e2' },
    projectId: 'proj-e2',
    meanings: rec.meanings,
    traces: rec.traces,
    claimIds: rec.claimIds,
    selectors: rec.selectors,
    now: 2000,
  });

  const oldChoice = layers.claims.find((c) => c.kind === 'choice' && c.line === 'l:s-cross-sectional');
  const newChoice = layers.claims.find((c) => c.kind === 'choice' && c.line === 'l:s-paired' && c.text.includes('paired within-subject'));
  const deferredChoice = layers.claims.find((c) => c.kind === 'choice' && c.text.includes('random-slope'));
  const oldFindings = layers.claims.filter((c) => c.kind === 'finding' && c.citedPaths.includes('results_all.csv'));
  const qcFinding = layers.claims.find((c) => c.kind === 'finding' && c.citedPaths.includes('qc_summary.csv'));
  const pairedFinding = layers.claims.find((c) => c.kind === 'finding' && c.citedPaths.includes('results_paired.csv'));

  // Zero alternative cross-leakage on both old & new Choice!
  assert.deepEqual(oldChoice.citedPaths, ['results_all.csv']);
  assert.deepEqual(oldChoice.alternatives[0].citedPaths, ['results_paired.csv']);
  assert.deepEqual(newChoice.citedPaths, ['results_paired.csv']);
  assert.deepEqual(newChoice.paths, ['results_paired.csv']);
  assert.deepEqual(newChoice.alternatives[0].citedPaths, ['results_all.csv']);

  // Supersession lifecycle & history preservation
  assert.equal(oldChoice.choiceStatus, 'superseded');
  assert.equal(oldChoice.supersededBy, newChoice.id);
  assert.equal(oldChoice.alternatives.length, 1, 'earlier branch original alternatives/rationale preserved');
  assert.equal(newChoice.choiceStatus, 'active');
  assert.deepEqual(newChoice.supersedes, [oldChoice.id]);
  assert.equal(deferredChoice.choiceStatus, 'deferred');

  // Downstream propagation onto old results_all.csv findings even with untouched bytes!
  assert.equal(oldFindings.length, 2);
  for (const f of oldFindings) {
    assert.equal(f.trace.files.some((tf) => tf.later), false, 'results_all.csv bytes never changed');
    assert.equal(f.choiceStatus, 'choice-superseded');
    assert.equal(f.supersededChoiceId, oldChoice.id);
    assert.equal(f.supersededByChoiceId, newChoice.id);
  }

  // New paired finding & unrelated QC branch remain clean/unaffected!
  assert.equal(pairedFinding.choiceStatus, undefined);
  assert.equal(qcFinding.choiceStatus, undefined);
  assert.equal(qcFinding.supersededChoiceId, undefined);
  assert.equal(qcFinding.supersededByChoiceId, undefined);

  // Also test explicit `[supersedes: <slot>]` + `[slot: cohort-design]` syntax without prose keyword.
  const slotNotes = [
    '## Round 1',
    '### Choices',
    '- [slot: cohort-design] Pooled model ([all.csv](all.csv)).',
    '### Key results',
    '- Effect = 0.84 ([all.csv](all.csv)).',
    '',
    '## Round 2',
    '### Choices',
    '- [slot: cohort-design] [supersedes: cohort-design] Paired model ([paired.csv](paired.csv)).',
    '### Key results',
    '- Effect = 0.21 ([paired.csv](paired.csv)).',
  ].join('\n');
  const slotLayers = buildSimpleLayers(slotNotes, { projectId: 'proj-slot' });
  const cR1 = slotLayers.claims.find((c) => c.kind === 'choice' && c.citedPaths.includes('all.csv'));
  const cR2 = slotLayers.claims.find((c) => c.kind === 'choice' && c.citedPaths.includes('paired.csv'));
  const fR1 = slotLayers.claims.find((c) => c.kind === 'finding' && c.citedPaths.includes('all.csv'));
  const fR2 = slotLayers.claims.find((c) => c.kind === 'finding' && c.citedPaths.includes('paired.csv'));
  assert.equal(cR1.choiceStatus, 'superseded');
  assert.equal(cR1.supersededBy, cR2.id);
  assert.deepEqual(cR2.supersedes, [cR1.id]);
  assert.equal(fR1.choiceStatus, 'choice-superseded');
  assert.equal(fR2.choiceStatus, undefined);
});

test('7. note-update.ts & hash.ts handle -0.0, scientific notation, and rounded values without false edits or throws', () => {
  // Exact decimal normalization via WP-01 primitives
  assert.equal(decimal('-0.0'), '0');
  assert.equal(decimal('-0'), '0');
  assert.equal(decimal('0.00'), '0');
  assert.equal(decimal(-0), '0');
  assert.equal(decimal('1.23e-08'), '1.23e-8');
  assert.equal(decimal('1.23e-8'), '1.23e-8');
  assert.equal(decimal('0.0000000123'), '1.23e-8');
  assert.equal(decimal('024'), null, 'leading-zero code must remain non-numeric');

  // 7a. 0 vs -0.0 produces ZERO bogus edits and does not throw!
  const leftZero = makeTable([{ id: 'SampleA', resid: '0' }, { id: 'SampleB', resid: '1.5' }], 'id');
  const rightNegZero = makeTable([{ id: 'SampleA', resid: '-0.0' }, { id: 'SampleB', resid: '1.5' }], 'id');
  const zeroQuote = 'SampleA baseline residual is 0.';
  const zeroProp = proposeNoteUpdate(zeroQuote, zeroQuote, leftZero, rightNegZero);
  assert.deepEqual(zeroProp.changes, []);
  assert.equal(zeroProp.preview, zeroQuote);
  assert.equal(zeroProp.matches[0].status, 'exact');

  // 7b. Scientific notation equivalence (1.23e-08 === 1.23e-8 === 0.0000000123) produces ZERO bogus edits without throwing!
  const leftSci = makeTable([{ gene: 'alpha', pval: '1.23e-08', lfc: '0.0581428' }], 'gene');
  const rightSciEq = makeTable([{ gene: 'alpha', pval: '0.0000000123', lfc: '0.0581428' }], 'gene');
  const sciQuote = 'Gene alpha has p = 1.23e-08 and fold change 0.058.';
  const sciEqProp = proposeNoteUpdate(sciQuote, sciQuote, leftSci, rightSciEq);
  assert.deepEqual(sciEqProp.changes, [], 'equivalent scientific notation and rounded value must yield 0 edits');
  assert.equal(sciEqProp.preview, sciQuote);
  assert.deepEqual(sciEqProp.matches.map((m) => m.status), ['exact', 'rounded']);

  // 7c. Genuine scientific-notation & rounded value changes produce clean minimal replacements!
  const rightSciChanged = makeTable([{ gene: 'alpha', pval: '4.56e-07', lfc: '0.142' }], 'gene');
  const sciChangedProp = proposeNoteUpdate(sciQuote, sciQuote, leftSci, rightSciChanged);
  assert.equal(sciChangedProp.changes.length, 2);
  assert.equal(sciChangedProp.preview, 'Gene alpha has p = 4.56e-07 and fold change 0.142.');

  // 7d. computeSubstantiveSig normalizes -0.0 and scientific notation and distinguishes >2^53 integers.
  assert.equal(
    computeSubstantiveSig('finding', 'Residual is 0 [check id=A, r=0]', ['t.csv']),
    computeSubstantiveSig('finding', 'Residual is -0.0 [check id=A, r=-0.0]', ['t.csv']),
  );
  assert.equal(
    computeSubstantiveSig('finding', 'p = 1.23e-08 [check id=A, p=1.23e-08]', ['t.csv']),
    computeSubstantiveSig('finding', 'p = 0.0000000123 [check id=A, p=1.23e-8]', ['t.csv']),
  );
  assert.notEqual(
    computeSubstantiveSig('finding', 'Count 9007199254740992', ['t.csv']),
    computeSubstantiveSig('finding', 'Count 9007199254740993', ['t.csv']),
  );
});

test('8. Migration guard preserves historical substantiveAt and boundSha256 when loading pre-WP-06 ledger JSON', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp06-migration-'));
  try {
    const notes = [
      '# Project notes',
      '',
      '## Ozone',
      '<!-- rho:session s-ozone -->',
      '',
      '### Key results',
      '- Finding: Month 05 p = 1.23e-08 resid = -0.0 [check month_key=month-05, p=1.23e-08, r=-0.0] [result.csv](result.csv).',
      '',
      '### Choices',
      '- Chose pooled model ([results_all.csv](results_all.csv)).',
      '  - Alternative: paired model ([results_paired.csv](results_paired.csv)).',
    ].join('\n');

    const parsed = notesMeaning(notes);
    const [findingStmt, choiceStmt] = parsed[0].statements;
    const birthAt = 1_700_000_000_000;
    const firstAt = 1_699_000_000_000;
    const upgradeNow = 1_760_000_000_000;
    const oldResultSha = sha256('result-v1');
    const newResultSha = sha256('result-v2-mutated');
    const oldAllSha = sha256('all-v1');

    // Synthesize pre-WP-06 ledger JSON (digit-stripped unscoped anchorHash + pre-WP-06 substantiveSig + union Choice paths).
    const legacyFindingAnchor = computeLegacyAnchorHash('s-ozone', 'finding', findingStmt.text, ['result.csv'], 0);
    const legacyFindingSig = computeLegacySubstantiveSig('finding', findingStmt.text, ['result.csv']);
    const choiceTextWithAlts = choiceStmt.text + ' ' + choiceStmt.alternatives.map((a) => a.text).join(' ');
    const legacyChoicePaths = ['results_all.csv', 'results_paired.csv'];
    const legacyChoiceAnchor = computeLegacyAnchorHash('s-ozone', 'choice', choiceStmt.text, legacyChoicePaths, 0);
    const legacyChoiceSig = computeLegacySubstantiveSig('choice', choiceTextWithAlts, legacyChoicePaths);

    const ledgerDir = path.join(dir, '.rho', 'rho');
    await fs.mkdir(ledgerDir, { recursive: true });
    await fs.writeFile(path.join(ledgerDir, 'claims-ledger.json'), JSON.stringify({
      schemaVersion: 1,
      updatedAt: birthAt,
      entries: [
        {
          anchorHash: legacyFindingAnchor,
          lineKey: 'l:s-ozone',
          claimId: computeLegacyClaimId('l:s-ozone', legacyFindingAnchor),
          kind: 'finding',
          exactQuote: findingStmt.quote.exact,
          prefixQuote: findingStmt.quote.prefix,
          suffixQuote: findingStmt.quote.suffix,
          substantiveSig: legacyFindingSig,
          firstSeenAt: firstAt,
          firstSeenTurn: 's-ozone/t1',
          firstSeenStep: 's:s-ozone/t1:n1',
          substantiveAt: birthAt,
          substantiveTurn: 's-ozone/t1',
          substantiveStep: 's:s-ozone/t1:n1',
          boundResourcesJson: JSON.stringify({ 'result.csv': { kept: null, sha256: oldResultSha } }),
          lastLine: findingStmt.line,
          updatedAt: birthAt,
        },
        {
          anchorHash: legacyChoiceAnchor,
          lineKey: 'l:s-ozone',
          claimId: computeLegacyClaimId('l:s-ozone', legacyChoiceAnchor),
          kind: 'choice',
          exactQuote: choiceStmt.quote.exact,
          prefixQuote: choiceStmt.quote.prefix,
          suffixQuote: choiceStmt.quote.suffix,
          substantiveSig: legacyChoiceSig,
          firstSeenAt: firstAt,
          firstSeenTurn: 's-ozone/t1',
          firstSeenStep: 's:s-ozone/t1:n1',
          substantiveAt: birthAt,
          substantiveTurn: 's-ozone/t1',
          substantiveStep: 's:s-ozone/t1:n1',
          boundResourcesJson: JSON.stringify({ 'results_all.csv': { kept: null, sha256: oldAllSha } }),
          lastLine: choiceStmt.line,
          updatedAt: birthAt,
        },
      ],
    }));

    const store = new ClaimsLedgerStore(dir, {}, '.rho/rho', 'proj-migrated');
    const snap = store.snapshot(() => []);
    assert.equal(snap.issue, undefined);
    assert.equal(snap.rows.length, 2);

    const upgraded = deriveNotesLedger({
      projectId: 'proj-migrated',
      notesText: notes,
      notesModifiedAt: upgradeNow,
      versions: [],
      keptOf: () => [],
      changedAt: (p) => (p === 'result.csv' ? upgradeNow : birthAt),
      contentHashOf: (p) => (p === 'result.csv' ? newResultSha : p === 'results_all.csv' ? oldAllSha : null),
      knownFiles: new Set(['result.csv', 'results_all.csv', 'results_paired.csv', 'project-notes.md']),
      makersByPath: new Map(),
      now: upgradeNow,
    }, snap.rows);

    const [upFinding, upChoice] = upgraded.meanings[0].statements;
    const trFinding = upgraded.traces.get(upFinding);
    const trChoice = upgraded.traces.get(upChoice);

    // Historical birth timestamps preserved (NEVER wiped to upgradeNow)!
    assert.equal(trFinding.substantiveAt, birthAt, 'migration must preserve historical finding substantiveAt');
    assert.equal(trChoice.substantiveAt, birthAt, 'migration must preserve historical choice substantiveAt');
    assert.equal(upgraded.upserts[0].firstSeenAt, firstAt);
    assert.equal(upgraded.upserts[1].firstSeenAt, firstAt);

    // Pre-existing bound SHA-256 preserved -> mutated result.csv still caught as stale!
    assert.equal(trFinding.files[0].boundSha256, oldResultSha);
    assert.equal(trFinding.files[0].currentSha256, newResultSha);
    assert.equal(trFinding.files[0].later, 'written');
    assert.equal(trChoice.files[0].later, false);

    // Claim IDs upgraded cleanly to project-scoped identities and proposal replaces legacy rows without bloat!
    assert.notEqual(upgraded.claimIds.get(upFinding), computeLegacyClaimId('l:s-ozone', legacyFindingAnchor));
    assert.equal(upgraded.migratedAnchors.size, 2);
    const proposal = store.propose(snap, upgraded.upserts, upgraded.migratedAnchors);
    assert.equal(proposal.issue, undefined);
    const serialized = JSON.parse(proposal.bytes);
    assert.equal(serialized.entries.length, 2, 'migrated proposal replaces legacy rows without duplicating capacity');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
