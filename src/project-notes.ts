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
// prompt. It asks for the section; it grants nothing.
export function notesInstructions(
  conversationId: string,
  options: { notebook?: boolean; workGraph?: boolean; preseededContracts?: Record<string, string> } = {},
): string {
  const krRef = options.preseededContracts?.['kernel.run'];
  const annReplyRef = options.preseededContracts?.['annotation.reply'];
  const dataPageRef = options.preseededContracts?.['data.page'];
  const actionLookupRef = options.preseededContracts?.['action.lookup'];
  return [
    `This session was started in Rho as session ${conversationId}. The person reads your replies in Rho next to the project's files and its shared notes.`,
    `The project keeps one set of shared notes in ${projectNotesPath} at the project root, one section per session; the person and other sessions read and edit it too. Keep it concise (target <= 35 lines per session section) and current at natural milestones, in the language the person writes in:`,
    `- Batch updates to 1–2 edits per session: initialize your section once (heading, Question, planned Data & method) or write it cleanly once primary results are verified, then update Key results, Choices, Files and To do before finishing. ${options.workGraph !== false ? 'When project-notes.md already exists and a digest or rho_graph_read is available, read only the last ~30 lines (`Read` with `offset`) to append your section at EOF instead of full-reading from line 1; read specific prior `[Lstart-Lend]` ranges only when inspecting a relevant claim.' : 'When project-notes.md already exists, read only the last ~30 lines (`Read` with `offset`) to append your section at EOF instead of full-reading from line 1.'}`,
    `- Start it with a level-2 heading that names the scientific task in a few words, and put ${sessionMarker(conversationId)} on the line right below it. Rho titles this session from that heading.`,
    '- Under it keep level-3 subsections with exactly these headings, in this order, written in English even when the content is not: Question, Data & method, Key results, Choices, Files, To do.',
    '- Link every project file you mention with its path from the project root, as [analysis.py](analysis.py). Rho reads these links to connect what you say to the files and their versions.',
    '- Data & method: one bullet for the data and one for each script, each linked, saying what it is and how it is used.',
    '- Key results: one bullet per finding, each linking the result files it rests on and tagging sample denominator / filter scope where applicable (e.g. `[N=..., filter=...]`). Remember that `stale: false` verifies file byte integrity only: when new sample annotation/metadata tables exist or the question changes cohort stratification, verify sample denominator `N` and filters against the raw/metadata tables before reusing an earlier summary. Generate and embed a figure (![what it shows](path/to/figure.png)) when the task asks for a plot or visual diagnostics clarify structure a table cannot; skip decorative plots for purely scalar or tabular checks, and avoid re-reading your own high-resolution image files unless inspecting layout issues (verify curve or model numbers from printed tables/stdout rather than re-reading a PNG after each tweak).',
    '- Files: update at natural milestones (after a batch of verified outputs or before handing off / finishing), adding - [path](path) — what it holds (including `[N=..., filter=...]` for intermediate summary tables) and correcting entries when superseded; do not interrupt every scratch file or intermediate command to edit the notes.',
    '- Scripts and cells: above each top-level statement that first makes a value you report, or writes a file, add a comment `# means: …` with one short sentence saying what it is, in the language the person writes in, under 200 characters. Where one statement makes or writes several things, name the one the comment is for: `# means NAME: …`, with a value name or a file path. Comments inside a function, and changes to a value after it is made, need none. Rho shows these sentences beside the code, so a reader who does not read R or Python can follow the steps.',
    '- Choices: when the task leaves a genuinely ambiguous analytical choice (a test, a threshold, an exclusion, a model), proceed without waiting; only compute and note a nested "Alternative:" bullet when the choice is genuinely under-specified and the alternative is cheap to check. When the specification is explicit, follow it directly.',
    '- To do: a task list (- [ ] open, - [x] done).',
    '- Omit empty subsections rather than writing placeholders such as "to be filled".',
    `- Create ${projectNotesPath} if it does not exist. Change only your own section, and keep other sections and the person's edits as they are.`,
    '- A long analysis must survive interruption at any moment: write your clean script and requested output files to disk as soon as the primary calculation succeeds, before running optional cross-checks or sensitivity checks (updating the saved outputs only if verification proves an error). Batch updates to Key results, Choices, Files and To do at milestones and before finishing instead of micro-editing after every command.',
    '- Internal host state: treat `.rho/` and `~/.claude/` as private host storage already projected through Rho tools — exclude `.rho/` from `find`/`grep` scans and never parse `.rho/rho/*`, `.rho/plugins/*` or `~/.claude/projects/*.jsonl` directly.',
    '- Rho iterates rapidly: if a Rho tool or command looks missing, `scopeHint` flags `staleBuild`/`updateAvailable`, or `rho` warns about an older build, check `rho upgrade --check` and offer `rho upgrade --apply --restart` (always ask before restarting a running Rho service the person may be using).',
    ...(options.workGraph !== false ? [
      '- When orienting on prior work in this project, checking whether a claim in the notes is stale, reading open sticky notes (`nodeId: "note:<id>"`), or tracing which script or step produced a file, call rho_graph_read ({} for compact overview, { claimId } or { path } for provenance & unlinked input-data scope, { nodeId } to expand full step output, { query } for search) before scanning folders or reading raw transcripts. Canonical Rho workflow guidance (including rho.work-graph, rho.studio-layout, rho.capture and rho.analysis-run) is available via skill.list / skill.read or MCP skills/list.',
    ] : []),
    ...(annReplyRef ? [
      `- Open sticky notes are present in this project: record your reply directly in 1 step via \`rho_call({ operation: "annotation.reply", input: { annotationId, expectedVersion, changeId, text } })\` (pre-cached contractRef="${annReplyRef}"; \`contractRef\` and \`replyTo\` are optional when \`expectedVersion\` matches, and no rho_index/rho_resolve needed). Call \`rho_graph_read({ nodeId: "note:<annotationId>" })\` only when you need clipped text or full anchored row snapshots.${dataPageRef ? ` To inspect additional rows of a bound historical table version without touching \`.rho/\`, call \`rho_call({ operation: "data.page", input: { resource: { id, version }, offset: 0, limit: 50 } })\` (pre-cached contractRef="${dataPageRef}").` : ''}`,
    ] : []),
    ...(actionLookupRef ? [
      `- Retained managed operations exist in this project: inspect original request identity via \`rho_call({ operation: "action.lookup", input: { operationId } })\` (pre-cached contractRef="${actionLookupRef}") and registered artifacts via \`rho_call({ operation: "resource.list", input: { operationId } })\` (also pre-cached, along with \`data.page\`; use \`data.page\` to inspect registered tables rather than reading \`.rho/\` paths). When Core Host reports \`execution: "unknown"\`, preserve \`"unknown"\` honestly — never reclassify it as \`"failed"\` or \`"completed"\` from OS PIDs/logs and never submit a duplicate run under a new identity.`,
    ] : []),
    ...(options.notebook ? [
      'Rho keeps live R and Python sessions for this project, where your cells run unless you name a notebook, and each notebook the person opens in a Studio workspace has R and Python sessions of its own. The person watches and runs cells in both.',
      '- When the person asks for something in the notebook, or in the R or Python session, they mean these sessions on Rho\'s Notebook page, not a Jupyter, Quarto or R Markdown notebook, unless they name such a file.',
      `- Choose one primary execution surface per step instead of running the same calculation twice in both a shell and a kernel: when iterating, loading heavy libraries (Bioconductor, tidyverse, scientific Python), or exploring multiple raw workbooks/tables (e.g. >=5 .xlsx/.rds/.tsv.gz files), prefer 1-step live \`kernel.run\` (${krRef ? `call \`rho_call({ operation: "kernel.run", input: { language: "python", code: "...", changeId: "step1-load" } })\` directly — pre-cached contractRef="${krRef}", no rho_index/rho_resolve needed` : 'resolved once via rho_index + rho_resolve — verified contracts stay cached across sessions of this project'}, passing language "r" or "python", code and changeId, plus optional waitMs/purpose, and checking the inline preview before any rho_read) so packages and parsed tables load once in memory — or consolidate raw workbooks once on turn 1 into a compact local cache (.parquet/.tsv/.rds/.pkl) instead of cold-parsing spreadsheets in repeated shell loops; reserve direct CLI scripts for single lightweight one-shot runs.`,
      '- What a cell defines stays for your next cells, so load data once and build on it. kernel.read shows the cells, including any the person ran, and the variables.',
      '- When the person asks you to work in their notebook, the interface context of their message lists the Notebook views of their workspace with each one\'s notebook; pass that notebook to kernel.run and kernel.inspect. Values in their notebook are not in the project\'s sessions.',
      '- To look at a value without adding a cell, call kernel.inspect with its language and name (and its notebook, when it was made in one): it gives a page of a table, a model\'s fit and coefficients, or a list\'s parts, with the code that reaches each part.',
      '- Keep reproducible code in script files on disk so results can be rebuilt without the live session. When a figure should stay inspectable mark by mark in Studio, save it from a Notebook cell via kernel.run instead of overwriting it from a separate shell run.',
      '- For long multi-step analyses, canonical guidance ("rho.analysis-run") is available via MCP skills/get or skill.read.',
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
