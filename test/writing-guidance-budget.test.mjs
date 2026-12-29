import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  notesInstructions,
  notesInstructionsMaxBytes,
  staticNotesInstructions,
  sessionMarker,
} from '../dist/project-notes.js';
import {
  buildSessionInstructions,
  buildTurnUtterance,
  formatTurn1DigestSuffix,
  isClaudeInlineDigest,
} from '../dist/conversation/driver.js';

const BUDGET_BYTES = 2600;
const STANDARD_CONV_ID = 'c-0123456789abcdef';
// 66-char realistic long session ID (non-hex segments avoid colliding with 64-hex hash check).
const LONG_CONV_ID_66 = 'c-sess-20261229-cohort-alpha-0123456789-long-session-id-abcdefghij';
// 128-char maximum conversation ID cap enforced by formatTurn1DigestSuffix.
const MAX_CONV_ID_128 = ('c-sess-' + 'rho-2026-wk08-'.repeat(10)).slice(0, 128);

const FULL_PRESEED = {
  'kernel.run': 'a'.repeat(64),
  'annotation.reply': 'b'.repeat(64),
  'data.page': 'c'.repeat(64),
  'action.lookup': 'd'.repeat(64),
};

function assertCoreWritingAndMaintenanceRules(text, label) {
  assert.match(text, /decisive limits in each copyable conclusion/i, `${label}: missing copyable-conclusion limit rule`);
  assert.match(text, /`rho\.clear-writing` via `skill\.read`/i, `${label}: missing rho.clear-writing skill.read pointer`);
  assert.match(text, /lead new result tables with IDs & key results/i, `${label}: missing reader-first table column rule`);
  assert.match(text, /keep chat to qualified finding & main link unless full chat output is asked/i, `${label}: missing concise-chat & user-override rule`);
  assert.match(text, /Verifiable `Finding`: exact paths & row keys\/fields/i, `${label}: missing verifiable Finding path/key rule`);
  assert.match(text, /state missing keys; never alter numbers to clear conflicts/i, `${label}: missing anti-fudging conflict discipline`);
  assert.match(text, /`Choice` with per-option links only at real forks/i, `${label}: missing Choice fork discipline`);
}

test('notesInstructions stays <= 2,600 UTF-8 bytes across all 8 primary switch combinations and long session IDs', () => {
  assert.equal(notesInstructionsMaxBytes, BUDGET_BYTES);
  assert.equal(LONG_CONV_ID_66.length, 66);
  assert.equal(MAX_CONV_ID_128.length, 128);

  for (const cid of [STANDARD_CONV_ID, LONG_CONV_ID_66, MAX_CONV_ID_128]) {
    let checked = 0;
    for (const workGraph of [false, true]) {
      for (const notebook of [false, true]) {
        for (const hintsEnabled of [false, true]) {
          checked++;
          const text = notesInstructions(cid, {
            workGraph,
            notebook,
            preseededContracts: hintsEnabled ? FULL_PRESEED : {},
          });
          const bytes = Buffer.byteLength(text, 'utf8');
          const label = `dynamic(len=${cid.length}, wg=${workGraph}, nb=${notebook}, hints=${hintsEnabled})`;
          assert.ok(bytes <= BUDGET_BYTES, `${label} exceeded ${BUDGET_BYTES} B: got ${bytes} B`);
          assert.ok(text.includes(sessionMarker(cid)), `${label}: missing session marker`);
          assert.ok(!/[a-f0-9]{64}/.test(text), `${label}: leaked 64-hex contractRef hash`);
          assertCoreWritingAndMaintenanceRules(text, label);
          if (workGraph) assert.match(text, /rho_graph_read/, `${label}: missing rho_graph_read`);
          else assert.doesNotMatch(text, /rho_graph_read/, `${label}: unexpected rho_graph_read when disabled`);
          if (notebook) assert.match(text, /rho_kernel_run/, `${label}: missing rho_kernel_run`);
          else assert.doesNotMatch(text, /rho_kernel_run/, `${label}: unexpected rho_kernel_run when disabled`);
          if (hintsEnabled) {
            assert.match(text, /`action\.lookup`.*operationId/, `${label}: missing action.lookup`);
            assert.match(text, /`execution: "unknown"` honest/, `${label}: missing unknown-state honesty`);
            assert.match(text, /`data\.page`.*offset: 0, limit: 50/, `${label}: missing data.page`);
          }
        }
      }
    }
    assert.equal(checked, 8);
  }

  // Also exhaust all 16 combinations separating openNotes/dataPage and managedOps.
  for (const workGraph of [false, true]) {
    for (const notebook of [false, true]) {
      for (const openNotes of [false, true]) {
        for (const managedOps of [false, true]) {
          const preseededContracts = {
            ...(openNotes ? { 'annotation.reply': 'b'.repeat(64), 'data.page': 'c'.repeat(64) } : {}),
            ...(managedOps ? { 'action.lookup': 'd'.repeat(64) } : {}),
          };
          const bytes = Buffer.byteLength(
            notesInstructions(MAX_CONV_ID_128, { workGraph, notebook, preseededContracts }),
            'utf8',
          );
          assert.ok(bytes <= BUDGET_BYTES, `16-way dynamic overflow: ${bytes} B`);
        }
      }
    }
  }
});

test('staticNotesInstructions stays <= 2,600 UTF-8 bytes across all 8 combinations and keeps prefix-cache invariance', () => {
  let checked = 0;
  for (const workGraph of [false, true]) {
    for (const notebook of [false, true]) {
      for (const hintsEnabled of [false, true]) {
        checked++;
        const opts = { workGraph, notebook, openNotes: hintsEnabled, managedOps: hintsEnabled };
        const a = staticNotesInstructions(opts);
        const b = staticNotesInstructions(opts);
        const bytes = Buffer.byteLength(a, 'utf8');
        const label = `static(wg=${workGraph}, nb=${notebook}, hints=${hintsEnabled})`;
        assert.equal(a, b, `${label}: must be byte-identical across calls`);
        assert.ok(bytes <= BUDGET_BYTES, `${label} exceeded ${BUDGET_BYTES} B: got ${bytes} B`);
        assert.doesNotMatch(a, /Rho session c-|Project working folder \(cwd\):/, `${label}: leaked per-session entropy`);
        assert.match(a, /ONLY inside `\.rho\/scratch\/`/, `${label}: missing scratch path rule`);
        assertCoreWritingAndMaintenanceRules(a, label);
        if (workGraph) assert.match(a, /rho_graph_read/, `${label}: missing rho_graph_read`);
        else assert.doesNotMatch(a, /rho_graph_read/, `${label}: unexpected rho_graph_read when disabled`);
        if (notebook) assert.match(a, /rho_kernel_run/, `${label}: missing rho_kernel_run`);
        else assert.doesNotMatch(a, /rho_kernel_run/, `${label}: unexpected rho_kernel_run when disabled`);
      }
    }
  }
  assert.equal(checked, 8);

  // Default call (used by Claude ACP) enables open-notes & managed-ops hints with zero session entropy.
  const defaultStatic = staticNotesInstructions({ notebook: true, workGraph: true });
  assert.equal(defaultStatic, staticNotesInstructions({ notebook: true, workGraph: true, openNotes: true, managedOps: true }));
  assert.ok(Buffer.byteLength(defaultStatic, 'utf8') <= BUDGET_BYTES);
});

test('driver dual-path instruction routing preserves prefix-cache invariance on Claude ACP and covers dynamic backends', () => {
  assert.equal(isClaudeInlineDigest('claude-acp', true, false), true);
  assert.equal(isClaudeInlineDigest('claude-acp', false, false), false);
  assert.equal(isClaudeInlineDigest('claude-acp', true, true), false);
  assert.equal(isClaudeInlineDigest('claude-cli', true, false), false);
  assert.equal(isClaudeInlineDigest('codex-acp', true, false), false);

  // Prefix-cache invariance: two distinct sessions & project roots on Claude ACP produce byte-identical system instructions.
  const acpA = buildSessionInstructions({
    backend: 'claude-acp',
    conversationId: STANDARD_CONV_ID,
    project: { root: '/projects/study-alpha', workspace: false, sources: [] },
    notebook: true,
    workGraphEnabled: true,
    bareSession: false,
    workDigestDisabled: false,
    preseededContracts: FULL_PRESEED,
    digestBlock: '<rho_work_state_digest>ignored on static path</rho_work_state_digest>',
  });
  const acpB = buildSessionInstructions({
    backend: 'claude-acp',
    conversationId: MAX_CONV_ID_128,
    project: { root: '/projects/study-beta-completely-different', workspace: true, sources: [{ id: 'raw', name: 'Raw', root: '/data/raw' }] },
    notebook: true,
    workGraphEnabled: true,
    bareSession: false,
    workDigestDisabled: false,
    preseededContracts: {},
    digestBlock: '<rho_work_state_digest>other digest</rho_work_state_digest>',
  });
  assert.equal(acpA.claudeInlineDigest, true);
  assert.equal(acpA.pathsBlock, '');
  assert.equal(acpA.digestBlock, '');
  assert.equal(acpA.instructions, acpB.instructions, 'Claude ACP system prompt must stay byte-identical across sessions');
  assert.ok(Buffer.byteLength(acpA.instructions, 'utf8') <= BUDGET_BYTES);
  assertCoreWritingAndMaintenanceRules(acpA.instructions, 'driver claude-acp');

  // Dynamic paths (`claude-cli`, `codex-acp`, and `claude-acp` with workGraph/digest disabled) all receive dynamic notesInstructions <= 2600 B.
  for (const [backend, workGraphEnabled, workDigestDisabled] of [
    ['claude-cli', true, false],
    ['codex-acp', true, false],
    ['acp', true, false],
    ['claude-acp', false, false],
    ['claude-acp', true, true],
  ]) {
    const built = buildSessionInstructions({
      backend,
      conversationId: LONG_CONV_ID_66,
      project: { root: '/projects/study-alpha', workspace: false, sources: [] },
      notebook: true,
      workGraphEnabled,
      bareSession: false,
      workDigestDisabled,
      preseededContracts: FULL_PRESEED,
      digestBlock: '',
    });
    assert.equal(built.claudeInlineDigest, false);
    assert.ok(Buffer.byteLength(built.notesBlock, 'utf8') <= BUDGET_BYTES, `${backend} notesBlock exceeded budget`);
    assertCoreWritingAndMaintenanceRules(built.notesBlock, `driver ${backend}`);
  }

  // Bare ablation disables notes instructions cleanly.
  const bare = buildSessionInstructions({
    backend: 'claude-acp',
    conversationId: STANDARD_CONV_ID,
    project: { root: '/projects/study-alpha' },
    notebook: true,
    workGraphEnabled: true,
    bareSession: true,
    workDigestDisabled: false,
  });
  assert.equal(bare.notesBlock, '');
  assert.equal(bare.instructions, '');
});

test('driver Turn-1 utterance preserves leading /command at byte offset 0 across digest, session context, and seed', () => {
  const digestSuffix = formatTurn1DigestSuffix({
    conversationId: LONG_CONV_ID_66,
    project: { name: 'ozone', root: '/projects/ozone' },
    rawDigest: '<rho_work_state_digest>\nLines: 1\n</rho_work_state_digest>',
  });
  assert.match(digestSuffix, new RegExp(`^\\n\\n<rho_work_state_digest session="${LONG_CONV_ID_66}"`));

  const fallbackSuffix = formatTurn1DigestSuffix({
    conversationId: MAX_CONV_ID_128,
    project: { name: 'ozone', root: '/projects/ozone' },
    rawDigest: '',
    bareSession: false,
  });
  assert.match(fallbackSuffix, new RegExp(`^\\n\\n<rho_session_context session="${MAX_CONV_ID_128}"`));

  for (const cmd of ['/compact', '/review results/report.md', '/model sonnet']) {
    for (const suffix of ['', digestSuffix, fallbackSuffix]) {
      const u = buildTurnUtterance({ text: cmd, turn1DigestSuffix: suffix });
      assert.equal(Buffer.from(u, 'utf8').indexOf(cmd), 0, `expected "${cmd}" at byte 0`);
      assert.ok(u.startsWith(cmd));
      if (suffix) assert.ok(u.endsWith(suffix));
    }
    // Even with a contextSeed on a forked session, a leading /command stays at byte offset 0.
    const seededCmd = buildTurnUtterance({
      text: cmd,
      contextSeed: '[Prior conversation record]\nTP53 summary',
      turn1DigestSuffix: fallbackSuffix,
    });
    assert.equal(Buffer.from(seededCmd, 'utf8').indexOf(cmd), 0, `expected seeded "${cmd}" at byte 0`);
  }

  // Ordinary non-slash prompt preserves existing ordering: contextSeed before user text, digest suffix trailing.
  const normal = buildTurnUtterance({
    text: 'Summarize May ozone results.',
    contextSeed: '[Prior conversation record]\nEarlier turn',
    turn1DigestSuffix: digestSuffix,
  });
  assert.ok(normal.startsWith('[Prior conversation record]'));
  assert.ok(normal.includes('Summarize May ozone results.'));
  assert.ok(normal.endsWith(digestSuffix));
});

test('skills/rho/operations/rho-clear-writing/SKILL.md enforces self-containment, reader-first tables, dual-gate .rho.html, and honesty', async () => {
  const skillPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../skills/rho/operations/rho-clear-writing/SKILL.md',
  );
  const raw = await fs.readFile(skillPath, 'utf8');

  // Frontmatter & legacy capability assertions preserved.
  assert.match(raw, /^---\nname: rho-clear-writing\ndescription: [^\n]+\n---/);
  assert.match(raw, /Hard facts lock/);
  assert.match(raw, /\[N=\.\.\., filter=\.\.\.\]/);

  // Minimal copyable unit self-containment & CSV integrity.
  assert.match(raw, /Minimal copyable unit self-containment/i);
  assert.match(raw, /opening summary.*review body.*table row.*figure caption/is);
  assert.match(raw, /scope \/ denominator/i);
  assert.match(raw, /comparison-direction limits/i);
  assert.match(raw, /Never insert human\s+prose header banners.*machine-readable CSV/is);

  // Reader-first main result tables & immutability of existing raw CSVs.
  assert.match(raw, /Reader-first main result tables/i);
  assert.match(raw, /entity identifiers.*core group numbers.*differences \/ effect sizes.*pass\/status judgment/is);
  assert.match(raw, /Never rewrite existing raw input CSVs/i);

  // Strict dual-gate for .rho.html & prohibition against JS statistics engine.
  assert.match(raw, /Strict dual-gate for interactive `\.rho\.html` pages/i);
  assert.match(raw, /toggle repeatedly among a small, finite set of statistical definitions/i);
  assert.match(raw, /Native tables, figures, and short prose\s+cannot reliably accomplish/is);
  assert.match(raw, /Forbidden to re-implement an independent statistical calculation engine in\s+HTML page JavaScript/is);
  assert.match(raw, /Precompute every view in the analysis script/i);

  // Plan 2 §06 finding/choice maintenance, graceful degradation, and explicit user-format respect.
  assert.match(raw, /Never alter or fudge reported numbers just to clear a conflict/is);
  assert.match(raw, /Real forks only for `Choice`/i);
  assert.match(raw, /If `skill\.read` is unavailable.*do not block delivery/is);
  assert.match(raw, /Never hardcode,\s+memorize, or smuggle benchmark or evaluation answers/is);
  assert.match(raw, /When the user explicitly asks for\s+full content directly in chat, respect their requested format/is);
});
