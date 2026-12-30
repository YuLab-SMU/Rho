// The project's one set of notes, shared by the person and every session: an ordinary
// Markdown file at the project root that Agents read and edit with their own tools. Each
// session started in Rho keeps one section, under a level-2 heading that names its task,
// with a marker line naming the session. That heading is the session's title in Studio.
export const projectNotesPath = 'project-notes.md';
// The protected resource is the browser tab: past this many bytes the notes are not read
// for titles, and sessions keep the titles their Agent or first message gave them.
export const notesLimits = { maxTitleBytes: 512 * 1024, titleChars: 80 };
export const notesInstructionsMaxBytes = 2600;

const marker = /^\s*<!--\s*rho:session\s+([A-Za-z0-9_.:-]+)\s*-->\s*$/;
export const sessionMarker = (conversationId: string) => `<!-- rho:session ${conversationId} -->`;

const coreWritingGuidance =
  '- Writing: include decisive limits in each copyable conclusion; read `rho.clear-writing` via `skill.read` before reports/reviews; lead new result tables with IDs & key results; keep chat to qualified finding & main link unless full chat output is asked.';
const findingMaintenanceGuidance =
  'Verifiable `Finding`: exact paths & row keys/fields (state missing keys; never alter numbers to clear conflicts); `Choice` with per-option links only at real forks. When to switch?';
const figuresAndCodeGuidance =
  '- Figures & code: skip decorative plots; use `rho_visual_read({mode:"scan",preset:"integrity"|"delta"})` for S0->S1/visual audits instead of re-reading high-res images. Put `# means: …` (< 200 chars, person\'s language) above top-level statements making reported values/files.';
const hygieneGuidance =
  '- Hygiene: write outputs once math succeeds; scratch ONLY inside `.rho/scratch/` (never `.rho/` root or `/tmp`; no `rm -rf *`). Never parse `.rho/rho/*`, `.rho/plugins/*` or `~/.claude/projects/*.jsonl`; skip `.rho/` in `find`/`grep`.';
const orientationGuidance =
  '- Orientation: call `rho_graph_read` (`{}`, `{claimId|path}`, `{nodeId}`, `{query}`) before scanning folders/logs; skills live in `skill.list`/`skill.read`.';
const managedOpsGuidance =
  '- Managed ops: use `action.lookup` (`{ operationId }`), `resource.list`/`data.page` (never `.rho/`); keep `execution: "unknown"` honest, never replay.';
const notebookGuidance =
  '- Notebook (`rho_kernel_run`): pick one surface per step; use `rho_kernel_run({language:"python"|"r",code})` for heavy tables/exploration, disk scripts for pipelines (avoid >8 micro-cells).';

// What a session started in Rho is told about the notes, appended to its Agent's own system
// prompt. Compact by design (<= 2.6 KB across all switch combinations) so Turn-1 prompt tax
// stays minimal; zero raw 64-hex contractRef hashes (LayeredMcp resolves authorized operations
// transparently by name).
export function notesInstructions(
  conversationId: string,
  options: { notebook?: boolean; workGraph?: boolean; preseededContracts?: Record<string, string> } = {},
): string {
  const hasOpenNotes = Boolean(options.preseededContracts?.['annotation.reply']);
  const hasManagedOps = Boolean(options.preseededContracts?.['action.lookup']);
  const hasDataPage = Boolean(options.preseededContracts?.['data.page']);
  return [
    `Rho session ${conversationId}: replies sit beside files & ${projectNotesPath} (one \`##\` per session, ${sessionMarker(conversationId)} next line; edit only your section).`,
    `- Shared notes (<=30L at milestones, person's language; skip read-only): \`rho_call({ operation: "notes.append", input: {changeId, title, sections:{question,dataAndMethod,keyResults,choices,files,todo}, replies?} })\` (omit empty; lead \`keyResults\` with main fact, number & primary [path](path) (leads Overview); no filler; final files only in \`files\`; \`- [ ] open, - [x] done\`; derived tables \`[N=..., filter=...]\`, \`stale: false\` checks bytes only; extend: \`{changeId, mode:"extend", title, body}\`). ${findingMaintenanceGuidance}`,
    coreWritingGuidance,
    figuresAndCodeGuidance,
    hygieneGuidance,
    ...(options.workGraph !== false ? [orientationGuidance] : []),
    ...(hasOpenNotes ? [
      `- Open notes: reply via \`rho_call({ operation: "annotation.reply", input: {annotationId, expectedVersion, handoffEpoch?, changeId, text, resolve?} })\` or \`notes.append\` \`replies\`.${hasDataPage ? ' Tables: `data.page` (`{ resource: { id, version }, offset: 0, limit: 50 }`).' : ''}`,
    ] : []),
    ...(hasManagedOps ? [managedOpsGuidance] : []),
    ...(options.notebook ? [notebookGuidance] : []),
  ].join('\n');
}

// Byte-identical, zero-session-entropy system prompt instructions for backends whose
// per-session metadata (`sessionId`, `project.root`, external `@sources`, open-note digest)
// is delivered in the Turn-1 user prompt (`<rho_work_state_digest>` / `<rho_session_context>`)
// or `SessionStart` hook. Keeping `conversationId`, `project.root` and per-session open-note
// toggles out of `systemPrompt` preserves the downstream ~12k-token tool-schema KV prefix cache
// across sessions while staying <= 2.6 KB across all configuration combinations.
export function staticNotesInstructions(
  options: { notebook?: boolean; workGraph?: boolean; openNotes?: boolean; managedOps?: boolean } = {},
): string {
  const includeOpenNotes = options.openNotes !== false;
  const includeManagedOps = options.managedOps !== false;
  return [
    `Rho session (Turn-1 \`<rho_work_state_digest>\`/\`<rho_session_context>\` gives ID, root, sources & open notes): keep scripts, results, figures & ${projectNotesPath} in cwd via relative paths.`,
    `- Shared notes (<=30L at milestones, person's language; skip read-only): \`rho_call({ operation: "notes.append", input: {changeId, title, sections:{question,dataAndMethod,keyResults,choices,files,todo}, replies?} })\` (auto-binds \`<!-- rho:session -->\`; omit empty; lead \`keyResults\` with main fact, number & primary [path](path) (leads Overview); no filler; final files only in \`files\`; \`- [ ] open, - [x] done\`; derived tables \`[N=..., filter=...]\`, \`stale: false\` checks bytes only; extend: \`{changeId, mode:"extend", title, body}\`). ${findingMaintenanceGuidance}`,
    coreWritingGuidance,
    figuresAndCodeGuidance,
    hygieneGuidance,
    ...(options.workGraph !== false ? [orientationGuidance] : []),
    ...(includeOpenNotes ? [
      '- Open notes: reply via `rho_call({ operation: "annotation.reply", input: {annotationId, expectedVersion, handoffEpoch?, changeId, text, resolve?} })` or `notes.append` `replies`. Tables: `data.page` (`{ resource: { id, version }, offset: 0, limit: 50 }`).',
    ] : []),
    ...(includeManagedOps ? [managedOpsGuidance] : []),
    ...(options.notebook ? [notebookGuidance] : []),
  ].join('\n');
}

// Conscious project path orientation appended to every Rho-started Agent session so the Agent
// always knows the project's canonical working root, whether it is a managed workspace, and every
// attached external source folder before reading or writing files.
export function projectPathsInstructions(
  project: { root: string; workspace?: boolean; sources?: Array<{ id: string; name: string; root: string }> },
  options: { workGraph?: boolean; bare?: boolean } = {},
): string {
  const external = (project.sources ?? []).filter(s => s.root !== project.root);
  if (!project.workspace && !external.length) {
    if (options.bare) return '';
    return `Project working folder (cwd): ${project.root} — write generated scripts, intermediate data, results, figures and ${projectNotesPath} inside this folder using relative paths (call project.paths if unsure of project roots or remote places).`;
  }
  const lines = [
    project.workspace
      ? `Project working folder (cwd; Rho-managed workspace, NOT a user-chosen folder): ${project.root}`
      : `Project working folder (cwd): ${project.root}`,
    `- Write generated scripts, intermediate data, results, figures and ${projectNotesPath} inside this working folder using project-relative paths; do not scatter deliverables into /tmp, your home directory, or attached external source folders unless explicitly asked.`,
    options.workGraph !== false
      ? '- When unsure which folders or remote compute places belong to this project, call project.paths (or check scopeHint from rho_index / paths in rho_graph_read) before writing files.'
      : '- When unsure which folders or remote compute places belong to this project, call project.paths (or check scopeHint from rho_index) before writing files.',
  ];
  if (project.workspace) {
    lines.push('- Because this project uses a Rho-managed workspace rather than a user-chosen folder, state clearly where outputs are written if the person expects them in another folder on disk.');
  }
  if (external.length) {
    lines.push('Attached external source folders (read inputs via their real disk path in R/Python/shell, or via @<sourceId>/<relative> in Rho file/document APIs):');
    for (const s of external) lines.push(`- @${s.id} (${s.name}): ${s.root}`);
  }
  lines.push('- If the person mentions a folder or file outside this working folder and its attached sources, verify whether they want to read from it, attach it as a source folder, or work in a project there instead of silently writing elsewhere.');
  return lines.join('\n');
}

// Backward-compatible narrow helper returning only external source mapping lines (empty when none exist).
export function projectSourcesInstructions(project: { root: string; workspace?: boolean; sources?: Array<{ id: string; name: string; root: string }> }): string {
  const external = (project.sources ?? []).filter(s => s.root !== project.root);
  if (!external.length) return '';
  return [
    `Project working directory (cwd; write scripts, generated results, figures and ${projectNotesPath} here): ${project.root}`,
    'Attached external source folders (read inputs from these paths directly; in Rho Files and document APIs they appear as @<sourceId>):',
    ...external.map(s => `- @${s.id} (${s.name}): ${s.root}`),
  ].join('\n');
}

export interface NotesSection { title: string; line: number; conversationId: string | null }
// A heading as a person reads it, without its Markdown marks.
const plain = (heading: string) => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').replace(/\s+#+\s*$/, '').trim();

// The notes' level-2 sections, each with the session its marker names, if any. A marker
// counts in the lines before the section's first text; headings inside code are not sections.
export function notesSections(text: string): NotesSection[] {
  return scanNotes(text).sections;
}

export function singleSessionSection(text: string, sessionId: string) {
  const { sections, closed } = scanNotes(text);
  return closed && sections.length === 1 && sections[0]?.conversationId === sessionId;
}

function scanNotes(text: string) {
  const out: NotesSection[] = [];
  let fence: string | null = null, open: NotesSection | null = null, looking = false;
  text.split('\n').forEach((line, index) => {
    const fenced = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenced) { fence = fence === null ? fenced[1]![0]! : fence === fenced[1]![0] ? null : fence; looking = false; return; }
    if (fence !== null) return;
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) { open = { title: plain(heading[1]!).slice(0, notesLimits.titleChars), line: index, conversationId: null }; out.push(open); looking = true; return; }
    if (/^#\s/.test(line)) { open = null; looking = false; return; }
    if (!looking || !open) return;
    const named = marker.exec(line);
    if (named) { if (!out.some(s => s.conversationId === named[1])) open.conversationId = named[1]!; looking = false; }
    else if (line.trim()) looking = false;
  });
  return { sections: out, closed: fence === null };
}

// Each session's title as its section names it.
export function sessionTitles(text: string): Map<string, string> {
  if (new TextEncoder().encode(text).length > notesLimits.maxTitleBytes) return new Map();
  return new Map(notesSections(text).flatMap(s => s.conversationId && s.title ? [[s.conversationId, s.title] as const] : []));
}

export interface NotesAppendSections {
  question?: string;
  dataAndMethod?: string;
  keyResults?: string;
  choices?: string;
  files?: string;
  todo?: string;
}

function notesHeading(title: string) {
  return title.replace(/[\r\n]+/g, ' ').trim().slice(0, notesLimits.titleChars) || 'Session notes';
}

export function renderNotesAddition(title: string, body: string) {
  return '\n### ' + notesHeading(title) + '\n' + body.trim() + '\n';
}

function formatNormalizedScalar(key: keyof NotesAppendSections, value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) {
      return value.map(v => formatNormalizedScalar(key, v)).filter(Boolean).join('; ');
    }
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${k}: ${formatNormalizedScalar(key, v)}`)
      .filter(Boolean)
      .join('; ');
  }
  return '';
}

function formatNormalizedListLine(key: keyof NotesAppendSections, item: string): string {
  const clean = item.replace(/\r?\n/g, ' ').trim();
  if (!clean) return '';
  if (key === 'todo') {
    return /^[-*]\s+\[[ xX]\]\s+/.test(clean) ? clean : `- [ ] ${clean.replace(/^[-*]\s+/, '')}`;
  }
  if (key === 'files') {
    const bare = clean.replace(/^[-*]\s+/, '').trim();
    if (/^\[[^\]]+\]\([^)]+\)/.test(bare) || /\s/.test(bare)) return `- ${bare}`;
    return `- [${bare}](${bare})`;
  }
  return /^[-*]\s+/.test(clean) ? clean : `- ${clean}`;
}

// Normalize accidental JSON object/array strings (e.g. `{"choice-a":"..."}` from structured tool
// calls) into valid Markdown bullets so `notesMeaning()` parses choices/files/todos reliably.
export function normalizeNotesSectionContent(key: keyof NotesAppendSections, raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('~~~')) return trimmed;
  const looksJsonObj = trimmed.startsWith('{') && trimmed.endsWith('}');
  const looksJsonArr = trimmed.startsWith('[') && trimmed.endsWith(']');
  if (!looksJsonObj && !looksJsonArr) return trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
  if (Array.isArray(parsed)) {
    const lines = parsed
      .map(item => formatNormalizedScalar(key, item))
      .map(item => formatNormalizedListLine(key, item))
      .filter(Boolean);
    return lines.length ? lines.join('\n') : trimmed;
  }
  if (parsed && typeof parsed === 'object') {
    const entries = Object.entries(parsed as Record<string, unknown>);
    const lines = entries
      .map(([k, v]) => {
        const val = formatNormalizedScalar(key, v);
        if (!val) return '';
        const kClean = k.replace(/\r?\n/g, ' ').trim();
        if (key === 'todo') return `- [ ] ${kClean}: ${val}`;
        if (key === 'files') {
          const looksPath = /[./\\]/.test(kClean) && !/\s/.test(kClean);
          return looksPath ? `- [${kClean}](${kClean}): ${val}` : `- **${kClean}**: ${val}`;
        }
        return `- **${kClean}**: ${val}`;
      })
      .filter(Boolean);
    return lines.length ? lines.join('\n') : trimmed;
  }
  return trimmed;
}

export interface NotesAppendCheckSpec {
  path: string;
  rows?: number;
  rowKey?: Record<string, string | number>;
  equals?: Record<string, string | number>;
  label?: string;
}

export function renderStructuredChecksLines(checks: readonly NotesAppendCheckSpec[] | undefined): string[] {
  if (!Array.isArray(checks) || !checks.length) return [];
  const out: string[] = [];
  for (const item of checks.slice(0, 16)) {
    const rel = typeof item?.path === 'string' ? item.path.trim() : '';
    if (!rel) continue;
    const clauses: string[] = [];
    if (typeof item.rows === 'number' && Number.isInteger(item.rows) && item.rows >= 0) {
      clauses.push(`@rows=${item.rows}`);
    }
    if (item.rowKey && typeof item.rowKey === 'object') {
      for (const [k, v] of Object.entries(item.rowKey)) {
        if (/^[a-zA-Z_]\w{0,63}$/.test(k) && (typeof v === 'string' || typeof v === 'number')) {
          const val = String(v).trim();
          if (val && !/[,\[\]\r\n]/.test(val)) clauses.push(`${k}=${val}`);
        }
      }
    }
    if (item.equals && typeof item.equals === 'object') {
      for (const [k, v] of Object.entries(item.equals)) {
        if (/^[a-zA-Z_]\w{0,63}$/.test(k) && (typeof v === 'string' || typeof v === 'number')) {
          const val = String(v).trim();
          if (val && !/[,\[\]\r\n]/.test(val)) clauses.push(`${k}=${val}`);
        }
      }
    }
    if (!clauses.length) continue;
    const prefix = typeof item.label === 'string' && item.label.trim()
      ? item.label.replace(/\r?\n/g, ' ').trim()
      : 'Verified table check';
    out.push(`- ${prefix} [${rel}](${rel}) [check ${clauses.join(', ')}]`);
  }
  return out;
}

export function renderNotesSection(
  conversationId: string,
  input: { title: string; sections?: NotesAppendSections; body?: string; checks?: readonly NotesAppendCheckSpec[] },
): string {
  const lines: string[] = [`## ${notesHeading(input.title)}`, sessionMarker(conversationId)];
  const ordered: Array<[keyof NotesAppendSections, string]> = [
    ['question', 'Question'],
    ['dataAndMethod', 'Data & method'],
    ['keyResults', 'Key results'],
    ['choices', 'Choices'],
    ['files', 'Files'],
    ['todo', 'To do'],
  ];
  const secs = input.sections ?? {};
  const checkLines = renderStructuredChecksLines(input.checks);
  let emittedKeyResults = false;
  for (const [key, heading] of ordered) {
    const raw = secs[key];
    if (typeof raw === 'string' && raw.trim()) {
      const normalized = normalizeNotesSectionContent(key, raw);
      if (normalized) {
        lines.push('', `### ${heading}`, normalized);
        if (key === 'keyResults') {
          emittedKeyResults = true;
          if (checkLines.length) lines.push(...checkLines);
        }
      }
    } else if (key === 'keyResults' && checkLines.length) {
      emittedKeyResults = true;
      lines.push('', `### ${heading}`, ...checkLines);
    }
  }
  if (!emittedKeyResults && checkLines.length) {
    lines.push('', '### Key results', ...checkLines);
  }
  if (typeof input.body === 'string' && input.body.trim()) {
    lines.push('', input.body.trim());
  }
  return lines.join('\n') + '\n';
}

// Compute a minimal UTF-16 range edit targeting ONLY the caller's session section in project-notes.md,
// leaving all other sessions and human-edited sections completely untouched.
export function computeNotesSectionEdit(
  existingText: string,
  conversationId: string,
  renderedSection: string,
): { from: number; to: number; insert: string; action: 'created' | 'updated' | 'appended' } {
  const normalizedSection = renderedSection.endsWith('\n') ? renderedSection : renderedSection + '\n';
  if (!existingText.trim()) {
    return {
      from: 0,
      to: existingText.length,
      insert: `# Project notes\n\n${normalizedSection}`,
      action: 'created',
    };
  }

  const lines = existingText.split('\n');
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  const sections = notesSections(existingText);
  const idx = sections.findIndex(s => s.conversationId === conversationId);
  if (idx >= 0) {
    const startLine = sections[idx]!.line;
    const nextLine = idx + 1 < sections.length ? sections[idx + 1]!.line : lines.length;
    const from = lineStarts[startLine]!;
    const to = nextLine < lines.length ? lineStarts[nextLine]! : existingText.length;
    const suffix = nextLine < lines.length ? '\n' : '';
    return { from, to, insert: normalizedSection + suffix, action: 'updated' };
  }

  const sep = existingText.endsWith('\n\n') ? '' : existingText.endsWith('\n') ? '\n' : '\n\n';
  return {
    from: existingText.length,
    to: existingText.length,
    insert: sep + normalizedSection,
    action: 'appended',
  };
}
