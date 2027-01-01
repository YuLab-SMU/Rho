import type { RhoOutput } from './contracts/contract.generated.js';
import { installText, readInstall, type Installed } from './installs.js';

// Only an explicit Agent limit report qualifies; an unknown outcome never does.
export function agentTurnLimit(turn: { state: string; problem?: string | null; result?: { kind?: string | null; reason?: string | null } | null }) {
  return turn.state === 'failed' && (turn.result?.kind === 'error_max_turns' || turn.result?.reason === 'max_turn_requests' || /^(?:Internal error: )?Reached maximum number of turns \(\d+\)\.?$/i.test(turn.problem ?? ''));
}

// ACP events are not chat bubbles. This model turns a retained conversation turn
// into the meaning a person reads: prose the Agent wrote, one line per action it
// took, and the few results that need a choice. Technical identity stays behind
// the row's disclosure; nothing here starts or reads an owner.
export type ConversationRead = RhoOutput<'conversation.read'>;
type WireTurn = ConversationRead['turns'][number];
// A command typed in a project terminal (terminal-work.ts): who typed it, by name, and what the terminal kept.
export interface TerminalStep { commandId: string; terminalId: string; cwd: string; by: string[]; enteredBy: string; stored: boolean; screens: number; problem: string | null }
type ConsoleStep = Pick<RhoOutput<'console.list'>['commands'][number], 'commandId' | 'cwd' | 'by' | 'state' | 'exit' | 'endedAt' | 'stop' | 'problem'>;
export type ConversationStep = WireTurn['steps'][number] & { failed?: boolean; outcomeAt?: string; terminal?: TerminalStep; console?: ConsoleStep };
export type ConversationTurn = Omit<WireTurn, 'steps'> & { steps: ConversationStep[] };
type AnswerTurn = Pick<ConversationTurn, 'steps' | 'answerSeq' | 'answerStatus'>;
// A missing final message does not promote earlier progress. Old records have
// no durable sequence and use their last non-empty prose after the last tool.
export function answerStep(turn: AnswerTurn) {
  if (turn.answerStatus === 'progress' || turn.answerStatus === 'missing' || turn.answerStatus === 'absent') return;
  if (turn.answerSeq !== undefined) return turn.steps.find(s => s.seq === turn.answerSeq && s.kind === 'text');
  const last = turn.steps.findLast(s => s.kind === 'tool' || s.kind === 'text' && !!s.text?.trim());
  return last?.kind === 'text' ? last : undefined;
}
export function replyText(turn: AnswerTurn, label = 'Partial reply') {
  const step = answerStep(turn);
  if (!step?.text) return '';
  return (step.cut || step.gap || turn.answerStatus === 'partial' ? '[' + label + ']\n\n' : '') + step.text;
}
export type SessionObservation = NonNullable<ConversationRead['observation']>;
// A command that ran and exited with a failing code failed; the Agent may report it as refused.
export type ActivityOutcome = NonNullable<ConversationStep['outcome']> | 'failed';
export type AgentAction = 'read' | 'edit' | 'write' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'project' | 'skill' | 'agents' | 'plan' | 'other';
export type TargetKind = 'path' | 'command' | 'query' | 'operation' | 'packages' | 'skill' | 'text' | null;

export interface Activity {
  key: string;
  step: ConversationStep;
  action: AgentAction;
  verb: string;
  target: string | null;
  targetKind: TargetKind;
  // The Agent's own human title and the full observed location, shown on demand.
  title: string | null;
  location: string | null;
  outcome: ActivityOutcome;
  // What a command installed, when it was an install.
  installed?: Installed;
  // The skill loaded or invoked by this step, when observed.
  skillName?: string;
}
export type Block =
  | { kind: 'text'; key: string; step: ConversationStep; streaming: boolean }
  | { kind: 'error'; key: string; step: ConversationStep }
  | { kind: 'activity'; key: string; activities: Activity[]; running: boolean; summary: string };

const verbs: Record<AgentAction, string> = { read: 'Read', edit: 'Edited', write: 'Wrote', delete: 'Deleted', move: 'Moved', search: 'Searched', execute: 'Ran', fetch: 'Fetched', project: 'Called', skill: 'Used skill', agents: 'Used', plan: 'Updated', other: 'Used' };
const byTool: Record<string, AgentAction> = {
  read: 'read', read_file: 'read', view: 'read', view_file: 'read', view_file_outline: 'read', view_code_item: 'read', view_image: 'read', notebookread: 'read', bashoutput: 'read',
  edit: 'edit', edit_file: 'edit', multiedit: 'edit', notebookedit: 'edit', str_replace_editor: 'edit', apply_patch: 'edit', replace_file_content: 'edit', multi_replace_file_content: 'edit',
  write: 'write', write_file: 'write', write_to_file: 'write', create: 'write',
  delete: 'delete', move: 'move', rename: 'move',
  grep: 'search', grep_search: 'search', glob: 'search', ls: 'search', list_dir: 'search', find: 'search', find_by_name: 'search', websearch: 'search', search_web: 'search',
  webfetch: 'fetch', read_url_content: 'fetch', webview_browser: 'fetch',
  bash: 'execute', shell: 'execute', run: 'execute', run_command: 'execute', command: 'execute', killshell: 'execute',
  task: 'agents', agent: 'agents', skill: 'skill', slashcommand: 'skill', toolsearch: 'agents', invoke_subagent: 'agents', send_message: 'agents', manage_subagents: 'agents',
  todowrite: 'plan', todoread: 'plan', enterplanmode: 'plan', exitplanmode: 'plan', update_focus: 'plan', update_steps: 'plan'
};
const byKind: Record<string, AgentAction> = { read: 'read', edit: 'edit', delete: 'delete', move: 'move', search: 'search', execute: 'execute', fetch: 'fetch', think: 'other', switch_mode: 'other', other: 'other' };
const summaries: Record<AgentAction, [string, string]> = {
  read: ['Read {n} file', 'Read {n} files'], edit: ['Edited {n} file', 'Edited {n} files'], write: ['Wrote {n} file', 'Wrote {n} files'],
  delete: ['Deleted {n} item', 'Deleted {n} items'], move: ['Moved {n} item', 'Moved {n} items'],
  search: ['Searched {n} time', 'Searched {n} times'], execute: ['Ran {n} command', 'Ran {n} commands'],
  fetch: ['Fetched {n} page', 'Fetched {n} pages'], project: ['Used {n} project operation', 'Used {n} project operations'],
  skill: ['Used {n} skill', 'Used {n} skills'],
  agents: ['Used {n} Agent tool', 'Used {n} Agent tools'], plan: ['Updated the plan', 'Updated the plan {n} times'],
  other: ['Used {n} tool', 'Used {n} tools']
};

const clean = (value: string | undefined | null) => { const text = value?.trim(); return text ? text : null; };
const separator = /[\\/]/;
// The panel names where the work happened without printing an absolute path.
// Paths inside the open project become relative; any other file keeps its last
// two segments. The row's disclosure retains the full observed path.
export function shortPath(value: string, root?: string | null) {
  if (!root) return value.split(separator).filter(Boolean).length > 2 ? '…/' + value.split(separator).filter(Boolean).slice(-2).join('/') : value;
  const base = root.replace(/[\\/]+$/, '');
  if (value === base) return value.split(separator).filter(Boolean).at(-1) ?? value;
  const head = base + (base.includes('\\') ? '\\' : '/');
  if (value.startsWith(head)) return value.slice(head.length);
  const parts = value.split(separator).filter(Boolean);
  return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : value;
}
const looksLikePath = (value: string) => separator.test(value) || /\.[A-Za-z0-9]{1,8}$/.test(value);
// A wrapper a person's own setup puts in front of commands: rtk compacts what a command
// prints for the model. It changes the printing, not what runs, so a command is named
// without it; the step's details keep what actually ran.
export const displayCommand = (command: string) => command.replace(/(^|&&|\|\||[;|(])(\s*)rtk\s+(?:proxy\s+)?(?=\S)/g, '$1$2');
// A command as read in this project: its folder named as "." and a leading "cd ." dropped. Only
// the display changes; the command runs again exactly as it was recorded.
export function inProject(command: string, root: string) {
  const roots = [root, root.replace(/^\/private(?=\/)/, ''), '/private' + root].filter((r, i, all) => r.length > 1 && all.indexOf(r) === i).sort((a, b) => b.length - a.length);
  let out = command;
  for (const r of roots) out = out.split(r + '/').join('').split(r).join('.');
  return out.replace(/^cd \.\s*(&&|;)\s*/, '');
}
// A command without the Agent's words, named by what each part runs: the program, and the
// script or flag that says what it does ("python3 analysis.py", "python3 -c"). Changing folder
// and printing separators say nothing and are left out.
export function briefOf(command: string) {
  const parts = segments(command).map(part => {
    const words = part.trim().replace(/^(\w+=\S*\s+)+/, '').replace(/\s*\d?>>?\s*\S+/g, '').split(/\s+/).filter(Boolean);
    const [name, ...rest] = words;
    if (!name || name === 'cd' || name === 'echo') return '';
    const what = rest.find(word => !word.startsWith('-'));
    const flag = rest[0] && /^-[cem]$/.test(rest[0]) ? rest[0] : null;
    if (rest.some(word => word.startsWith('<<'))) return name + ' inline script';
    return name + (flag ? ' ' + flag : what && /\.(py|r|sh|jl|js|mjs|pl|rb)$/i.test(what) ? ' ' + what.replace(/^['"]|['"]$/g, '') : '');
  }).filter(Boolean).filter((part, i, all) => all[i - 1] !== part);
  return parts.length ? parts.join(' → ') : command;
}
// A command line's parts between &&, ||, ; and |, outside quotes; a here-document's body and
// the lines after the first are not parts.
export function segments(command: string) {
  const out: string[] = [];
  let part = '', quote: string | null = null;
  const line = command.split('\n')[0] ?? '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '\\' && quote !== "'") { part += c + (line[i + 1] ?? ''); i++; continue; }
    if (quote) { if (c === quote) quote = null; part += c; continue; }
    if (c === '"' || c === "'") { quote = c; part += c; continue; }
    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||') { out.push(part); part = ''; i++; continue; }
    if (c === ';' || c === '|') { out.push(part); part = ''; continue; }
    part += c;
  }
  out.push(part);
  return out.map(p => p.trim()).filter(Boolean);
}
export const several = (command: string) => command.includes('\n') || segments(command).length > 1;
// How long a step took, from the Agent's last description of it to its result; null while
// it runs or when Rho heard of it only once.
export function stepDuration(step: ConversationStep): number | null {
  if (!step.startedAt || (step.outcome ?? 'requested') === 'requested') return null;
  const ms = Date.parse(step.at) - Date.parse(step.startedAt);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
export function durationText(ms: number) {
  if (ms < 10_000) return (Math.max(ms, 100) / 1000).toFixed(1) + ' s';
  if (ms < 60_000) return Math.round(ms / 1000) + ' s';
  const minutes = Math.floor(ms / 60_000), seconds = Math.round((ms % 60_000) / 1000);
  return minutes + ' min' + (seconds ? ' ' + seconds + ' s' : '');
}
// Claude Code answers a call it would not start (input it could not parse, a refused permission)
// with a tool_use_error and no exit code: the step was refused, nothing ran.
function refusedBeforeRunning(step: ConversationStep) {
  return step.outcome === 'rejected' && step.exitCode === undefined && /^\s*<tool_use_error>/.test(step.output?.text ?? '');
}
// How a command ended, in the words a person uses: its exit code when the Agent reported one.
export function commandEnd(step: ConversationStep): string | null {
  const outcome = step.outcome ?? 'requested';
  if (outcome === 'requested') return null;
  if (step.console?.state === 'not-started') return 'Not started';
  const signal = step.console?.exit?.signal;
  const exit = signal ? 'Signal ' + signal : step.exitCode !== undefined ? 'Exit ' + step.exitCode : null;
  if (step.console?.state === 'stopped') return exit ? 'Stopped · ' + exit : 'Stopped';
  if (exit) return exit;
  if (step.failed) return 'Failed';
  return outcome === 'returned' ? 'Finished' : outcome === 'rejected' ? (step.output && !refusedBeforeRunning(step) ? 'Failed' : 'Refused') : 'Outcome unknown';
}
function rhoTool(tool: string, step: ConversationStep): Pick<Activity, 'action' | 'verb' | 'target' | 'targetKind'> | null {
  if ((tool === 'mcp__rho__rho_call' || tool === 'mcp.rho.rho_call')) return { action: 'project', verb: 'Called', target: clean(step.operation) ?? 'a project operation', targetKind: step.operation ? 'operation' : 'text' };
  if ((tool === 'mcp__rho__rho_index' || tool === 'mcp.rho.rho_index')) return { action: 'project', verb: 'Looked up', target: 'project operations', targetKind: 'text' };
  if ((tool === 'mcp__rho__rho_resolve' || tool === 'mcp.rho.rho_resolve')) return { action: 'project', verb: 'Read', target: 'operation contracts', targetKind: 'text' };
  if (tool === 'mcp__rho__rho_read') return { action: 'project', verb: 'Read', target: 'a kept result', targetKind: 'text' };
  return null;
}

function extractSkillNameFromPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const norm = value.replace(/\\/g, '/');
  const match = norm.match(/(?:^|\/)(?:\.(?:claude|codex|agents|cursor|workbuddy|codebuddy)\/skills|(?:gemini\/antigravity|config\/opencode)\/skills|skills\/rho\/operations|skills)\/(?:\.system\/)?([^/\s'"]+)\/SKILL\.md(?:\b|$)/i);
  if (match?.[1]) return match[1];
  if (/(?:^|\/)skills\/rho\/SKILL\.md(?:\b|$)/i.test(norm)) return 'rho';
  return null;
}

function detectSkillInvocation(tool: string, detail: string | null, title: string | null, location: string | null, operation: string | null): string | null {
  const lower = tool.toLowerCase();
  if (lower === 'skill' || lower === 'slashcommand') {
    const raw = (detail ?? title ?? '').replace(/^(?:skill|use skill|invoke skill)[:\s]+/i, '').replace(/^[/$]+/, '').trim();
    const first = raw.split(/[\s,]+/)[0];
    return first ? first.slice(0, 120) : 'skill';
  }
  if (operation === 'skills.read' || operation === 'skill.read') {
    const raw = detail ?? title;
    return raw ? raw.slice(0, 120) : null;
  }
  const fromPath = extractSkillNameFromPath(detail) ?? extractSkillNameFromPath(location) ?? extractSkillNameFromPath(title);
  if (fromPath) return fromPath;
  if (detail) {
    const cli = detail.match(/\brho\s+(?:skills\s+get|tool\s+skills)\s+([A-Za-z0-9._:/-]+)/);
    if (cli?.[1]) return cli[1].replace(/^['"]|['"]$/g, '').slice(0, 120);
  }
  return null;
}

export function toolActivity(step: ConversationStep, location: string | null, root?: string | null, key?: string): Activity {
  const tool = step.tool ?? '';
  const detail = clean(step.detail), rawTitle = clean(step.title);
  // Some Agents repeat the command as the title; do not show it twice.
  const title = rawTitle && rawTitle !== detail ? rawTitle : null;
  const ran = step.exitCode !== undefined || step.output !== undefined && !refusedBeforeRunning(step);
  const outcome: ActivityOutcome = step.failed || step.exitCode !== undefined && step.exitCode !== 0 || step.outcome === 'rejected' && ran ? 'failed' : step.outcome ?? 'requested';
  const special = rhoTool(tool, step);
  if (special) return { key: key ?? step.id ?? tool, step, title, location, outcome, ...special };
  const skillName = detectSkillInvocation(tool, detail, title, location, clean(step.operation));
  if (skillName) {
    const isReadOrSkill = ['read', 'read_file', 'view', 'view_file', 'skill', 'slashcommand', 'bash', 'shell', 'run', 'run_command', 'command', ''].includes(tool.toLowerCase()) || step.toolKind === 'read' || step.toolKind === 'execute';
    if (isReadOrSkill) {
      return { key: key ?? step.id ?? tool + '-' + step.at, step, action: 'skill', verb: 'Used skill', target: skillName, targetKind: 'skill', skillName, title, location, outcome };
    }
  }
  const action = byTool[tool.toLowerCase()] ?? byKind[step.toolKind ?? ''] ?? 'other';
  const verb = tool.toLowerCase() === 'toolsearch' ? 'Found' : tool.toLowerCase() === 'task' ? 'Delegated' : verbs[action];
  const path = action === 'read' || action === 'edit' || action === 'write' || action === 'delete' || action === 'move';
  let target: string | null = null, targetKind: TargetKind = 'text';
  if (tool.toLowerCase() === 'toolsearch') { target = detail ?? title ?? 'Agent tools'; targetKind = detail ? 'query' : 'text'; }
  else if (action === 'project') { target = clean(step.operation) ?? title ?? detail; targetKind = step.operation ? 'operation' : 'text'; }
  else if (path) { target = detail ? shortPath(detail, root) : location ? shortPath(location, root) : title; targetKind = detail || location ? 'path' : 'text'; }
  else if (action === 'execute') {
    // A command that installs packages reads as what it installed; its command stays in the details.
    const installed = detail ? readInstall(detail, step.output?.text) : null;
    if (installed) return { key: key ?? step.id ?? tool + '-' + step.at, step, action, verb: outcome === 'returned' ? 'Installed' : outcome === 'requested' ? 'Installing' : 'Tried to install', target: installText(installed), targetKind: 'packages', installed, title, location, outcome };
    target = detail ? displayCommand(detail) : (title && title.toLowerCase() !== tool.toLowerCase() ? title : null); targetKind = detail ? 'command' : 'text';
  }
  else if (action === 'search') { target = detail ?? title; targetKind = detail ? 'query' : 'text'; }
  else if (action === 'fetch') { target = detail ?? title; targetKind = 'text'; }
  else { target = title ?? detail; targetKind = detail && looksLikePath(detail) ? 'path' : 'text'; }
  return { key: key ?? step.id ?? tool + '-' + step.at, step, action, verb, target, targetKind, title, location, outcome };
}

// Files are counted once however often the Agent touched them: nine edits of one script
// are "Edited 1 file". Other actions count each time they happened. Installs are named by
// their packages, "Installed pandas, statsmodels", and are not counted as commands.
const onFiles = new Set<AgentAction>(['read', 'edit', 'write', 'delete', 'move']);
export function activitySummary(activities: Activity[]) {
  const seen = new Map<string, Set<string>>();
  activities.forEach((activity, i) => {
    const group = activity.installed ? activity.verb : activity.skillName ? 'Used skill' : activity.action;
    const file = activity.installed ? activity.installed.packages.map(p => p.name).join('\n') || 'packages from ' + activity.installed.from
      : activity.skillName ? activity.skillName
      : onFiles.has(activity.action) ? activity.location ?? activity.step.detail ?? activity.target : null;
    const named = seen.get(group) ?? new Set<string>();
    for (const name of activity.installed ? file!.split('\n') : [file ?? '#' + i]) named.add(name);
    seen.set(group, named);
  });
  const listed = (names: string[]) => names.length > 3 ? names.slice(0, 3).join(', ') + ` and ${names.length - 3} more` : names.join(', ');
  const parts = [...seen].map(([group, named]) => group === 'Used skill' ? (named.size === 1 ? 'Used skill ' : 'Used skills ') + listed([...named])
    : group in summaries ? summaries[group as AgentAction][named.size === 1 ? 0 : 1].replace('{n}', String(named.size)) : group + ' ' + listed([...named]));
  const count = (outcome: ActivityOutcome) => activities.filter(a => a.outcome === outcome).length;
  const failed = count('failed'), refused = count('rejected'), unknown = count('unknown');
  if (failed) parts.push(failed + ' failed');
  if (refused) parts.push(refused + ' refused');
  if (unknown) parts.push(unknown + ' with unknown outcome');
  return parts.join(' · ');
}

// Consecutive tool steps form one run; prose and errors stand between runs.
// The Agent's final words never disappear behind an activity disclosure, and a
// run that is still happening is rendered in the open.
export function conversationBlocks(turn: ConversationTurn, observation?: SessionObservation | null, root?: string | null): Block[] {
  const failure = turn.state === 'failed' ? turn.result?.message ?? turn.problem : null;
  const steps = turn.steps.filter(step => !(step.kind === 'error' && step.text === failure) && !(step.kind === 'text' && !step.text?.trim()));
  const locations = new Map<string, string>();
  for (const tool of observation?.tools ?? []) if (tool.id && tool.locations.length) locations.set(tool.id, tool.locations[0].path);
  const blocks: Block[] = [];
  let index = 0;
  for (const step of steps) {
    const position = step.seq ?? index;
    const key = step.id ?? step.kind + '-' + position;
    const last = blocks.at(-1);
    if (step.kind === 'tool') {
      const activity = toolActivity(step, step.id ? locations.get(step.id) ?? null : null, root, key + '-' + position);
      // A finished turn cannot still be performing a tool; the outcome is unknown.
      if (turn.state !== 'running' && activity.outcome === 'requested') activity.outcome = 'unknown';
      if (last?.kind === 'activity') last.activities.push(activity);
      else blocks.push({ kind: 'activity', key: 'a-' + key, activities: [activity], running: false, summary: '' });
    } else if (step.kind === 'text') {
      // An ACP message identity may appear before and after a tool call; the block
      // position keeps the React key unique across both text steps.
      blocks.push({ kind: 'text', key: 't-' + position + '-' + (step.id ?? ''), step, streaming: turn.state === 'running' && index === steps.length - 1 });
    } else blocks.push({ kind: 'error', key: 'e-' + position, step });
    index++;
  }
  const last = blocks.at(-1);
  if (last?.kind === 'activity' && turn.state === 'running') last.running = true;
  for (const block of blocks) if (block.kind === 'activity') block.summary = activitySummary(block.activities);
  return blocks;
}

// The one plan entry a person needs while the Agent works, if it reported a plan.
export function currentPlanEntry(observation?: SessionObservation | null) {
  const entries = observation?.plan?.entries ?? [];
  return entries.find(entry => entry.status === 'in_progress') ?? entries.find(entry => entry.status === 'pending') ?? null;
}
