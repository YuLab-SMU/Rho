// The project's one set of notes, shared by the person and every session: an ordinary
// Markdown file at the project root that Agents read and edit with their own tools. Each
// session started in Rho keeps one section, under a level-2 heading that names its task,
// with a marker line naming the session. That heading is the session's title in Studio.
export const projectNotesPath = 'project-notes.md';
// The protected resource is the browser tab: past this many bytes the notes are not read
// for titles, and sessions keep the titles their Agent or first message gave them.
export const notesLimits = { maxTitleBytes: 512 * 1024, titleChars: 80 };

const marker = /^\s*<!--\s*rho:session\s+([A-Za-z0-9_.:-]+)\s*-->\s*$/;
export const sessionMarker = (conversationId: string) => `<!-- rho:session ${conversationId} -->`;

// What a session started in Rho is told about the notes, appended to its Agent's own system
// prompt. Compact by design (<= 2.6 KB) so Turn-1 prompt tax stays minimal; zero raw 64-hex
// contractRef hashes (LayeredMcp resolves authorized operations transparently by name).
export function notesInstructions(
  conversationId: string,
  options: { notebook?: boolean; workGraph?: boolean; preseededContracts?: Record<string, string> } = {},
): string {
  const hasOpenNotes = Boolean(options.preseededContracts?.['annotation.reply']);
  const hasManagedOps = Boolean(options.preseededContracts?.['action.lookup']);
  const hasDataPage = Boolean(options.preseededContracts?.['data.page']);
  return [
    `Rho session ${conversationId}: the person reads your replies beside the project's files and shared ${projectNotesPath} (one level-2 heading per session with ${sessionMarker(conversationId)} on the next line; Change only your own section).`,
    `- Shared notes (<= 30 lines at natural milestones in the language the person writes in; skip on pure read-only / no-change checks): use 1-step zero-read \`rho_call({ operation: "notes.append", input: { changeId, title, sections: { question, dataAndMethod, keyResults, choices, files, todo }, replies? } })\` instead of full-reading ${projectNotesPath} (omit empty sections; \`- [ ] open, - [x] done\`, link files [path](path), tag derived tables \`[N=..., filter=...]\` — \`stale: false\` checks bytes only).`,
    '- Figures & code: skip decorative plots for scalar/tabular checks; when auditing figures or verifying S0→S1 visual updates, prefer `rho_visual_read({ mode: "scan", preset: "integrity"|"delta" })` (<=2 scans/turn: zero-chrome contact sheet with fiducials, mechanical integrity alerts & S0→S1 diff) over re-reading raw PNGs. Above each top-level statement creating a reported value or file, put `# means: …` (or `# means NAME: …` for multiple outputs), under 200 characters, in the language the person writes in.',
    '- Resilience & hygiene: write primary scripts/outputs as soon as core math succeeds; keep temporary scratch files inside `.rho/scratch/` (auto-ignored) instead of `/tmp` command-substitution removals. Never parse `.rho/rho/*`, `.rho/plugins/*`, or `~/.claude/projects/*.jsonl`, and exclude `.rho/` from `find`/`grep`.',
    ...(options.workGraph !== false ? [
      '- Orientation: call `rho_graph_read` (`{}` overview, `{ claimId }`/`{ path }` lineage & subset check, `{ nodeId }` expand, `{ query }` search) before scanning folders or logs. Skills (`rho.work-graph`, `rho.analysis-run`, `rho.studio-layout`) are in `skill.list`/`skill.read` or MCP `skills/list`.',
    ] : []),
    ...(hasOpenNotes ? [
      `- Open sticky notes: reply via \`rho_call({ operation: "annotation.reply", input: { annotationId, expectedVersion, handoffEpoch?, changeId, text } })\` or \`notes.append\` \`replies: [{ annotationId, expectedVersion?, handoffEpoch?, text }]\`.${hasDataPage ? ' Page bound tables via `rho_call({ operation: "data.page", input: { resource: { id, version }, offset: 0, limit: 50 } })`.' : ''}`,
    ] : []),
    ...(hasManagedOps ? [
      '- Managed operations: inspect via `rho_call({ operation: "action.lookup", input: { operationId } })` and `resource.list`/`data.page` (never read `.rho/`). When Core reports `execution: "unknown"`, preserve `"unknown"` honestly and never replay under a new identity.',
    ] : []),
    ...(options.notebook ? [
      '- Live Notebook (`rho_kernel_run`): choose one primary execution surface per step. For iterative work, heavy libraries, or >=3 `.xlsx`/`.rds`/`.tsv.gz` files, prefer `rho_kernel_run({ language: "python"|"r", code })` (keeps data/packages live in RAM and syncs cells/variables/plots with Studio Notebook; pass `notebook` for a workspace notebook, and keep reproducible scripts on disk).',
    ] : []),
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
  return out;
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

export function renderNotesSection(
  conversationId: string,
  input: { title: string; sections?: NotesAppendSections; body?: string },
): string {
  const cleanTitle = input.title.replace(/[\r\n]+/g, ' ').trim().slice(0, notesLimits.titleChars) || 'Session notes';
  const lines: string[] = [`## ${cleanTitle}`, sessionMarker(conversationId)];
  const ordered: Array<[keyof NotesAppendSections, string]> = [
    ['question', 'Question'],
    ['dataAndMethod', 'Data & method'],
    ['keyResults', 'Key results'],
    ['choices', 'Choices'],
    ['files', 'Files'],
    ['todo', 'To do'],
  ];
  const secs = input.sections ?? {};
  for (const [key, heading] of ordered) {
    const raw = secs[key];
    if (typeof raw === 'string' && raw.trim()) {
      lines.push('', `### ${heading}`, raw.trim());
    }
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
