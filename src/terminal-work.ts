import type { RhoOutput } from './contracts/contract.generated.js';
import type { ConversationStep } from './conversation-presentation.js';
import type { GraphTurn } from './work-graph.js';

export type TerminalCommandRecord = RhoOutput<'console.terminal.commands'>['commands'][number];
export interface TerminalOwner { conversationId: string; principal: string | null }

// The commands typed in the project's terminals, in the work record the Graph draws. They are
// steps like an Agent's own commands, with what the terminal recorded of them: who typed each,
// the folder, its exit status and the start of what it printed. A command an Agent entered while
// a message of its conversation in Rho was being answered is a step of that message. Every other
// command is a step of a "Typed in the terminal" message of whoever entered it: the person, or an
// Agent working from outside Rho; such a message is a run of their commands with no pause longer
// than gapMs. Commands are drawn from when they started until they ended, and a file is drawn as
// changed by one only when it changed while that command ran.
export const terminalWorkLimits = { gapMs: 30 * 60_000, slackMs: 2000 };
export const personPrincipal = 'browser:local';

const time = (iso?: string | null) => { const value = iso ? Date.parse(iso) : NaN; return Number.isFinite(value) ? value : null; };
const bytes = (text: string) => new TextEncoder().encode(text).length;

export function terminalStep(command: TerminalCommandRecord, name: (principal: string) => string): ConversationStep {
  const ended = command.state !== 'running';
  return { kind: 'tool', id: 'terminal:' + command.commandId, at: command.endedAt ?? command.startedAt, startedAt: command.startedAt, tool: 'Bash', detail: command.command,
    outcome: !ended ? 'requested' : command.state === 'exited' ? 'returned' : 'unknown',
    ...(command.state === 'exited' && command.exit !== null ? { exitCode: command.exit, ...(command.exit !== 0 ? { failed: true } : {}) } : {}),
    ...(command.output ? { output: { text: command.output, bytes: command.outputBytes, lines: command.output.split('\n').length, cut: command.cut || command.outputBytes > bytes(command.output) + 1 } } : {}),
    terminal: { commandId: command.commandId, terminalId: command.terminalId, cwd: command.cwd, by: command.by.map(name), enteredBy: name(command.enteredBy), stored: command.stored, screens: command.screens, problem: command.problem } };
}

// The turns with the terminal's commands among them: some added to an Agent's own messages, the
// rest in messages of their own.
export function terminalWork(turns: readonly GraphTurn[], commands: readonly TerminalCommandRecord[], owners: readonly TerminalOwner[], name: (principal: string) => string, now: number): GraphTurn[] {
  return commandWork(turns, terminalFacts(commands, name), owners, now);
}

export type ConsoleCommandRecord = RhoOutput<'console.list'>['commands'][number];

// A process can return a non-zero code. Keep the observation distinct from
// the process status, and leave any enclosing Agent turn's judgment alone.
const consoleOutcomes = {
  running: 'requested', continuing: 'requested', exited: 'returned',
  stopped: 'returned', 'not-started': 'rejected', unknown: 'unknown',
} as const satisfies Record<ConsoleCommandRecord['state'], NonNullable<ConversationStep['outcome']>>;

function consoleStep(command: ConsoleCommandRecord): ConversationStep {
  const { commandId, cwd, by, state, exit, endedAt, stop, problem } = command;
  const failed = state === 'exited' && (exit?.signal || (exit?.code != null && exit.code !== 0));
  return {
    kind: 'tool',
    id: 'console:' + commandId,
    at: endedAt ?? command.startedAt,
    startedAt: command.startedAt,
    tool: 'Bash',
    operation: 'console.run',
    toolKind: 'execute',
    detail: command.command,
    outcome: consoleOutcomes[state],
    console: { commandId, cwd, by, state, exit, endedAt, stop, problem },
    ...(failed ? { failed: true } : {}),
    ...(state !== 'not-started' && exit?.code != null ? { exitCode: exit.code } : {}),
  };
}

// Non-interactive console.run commands not already inside an owned conversation turn become
// first-class Graph turns, symmetric with terminalWork.
export function consoleCommandWork(
  turns: readonly GraphTurn[],
  commands: readonly ConsoleCommandRecord[],
  owners: readonly TerminalOwner[],
  name: (principal: string) => string,
  now: number,
): GraphTurn[] {
  return commandWork(turns, consoleFacts(commands, name), owners, now);
}

// Produce the exact step once. Grouping and the cache consume the same finite
// observation, without reading the console logs or terminal screen recordings.
export interface CommandFact {
  kind: 'terminal' | 'console';
  commandId: string;
  by: string;
  agent: string;
  startedAt: string;
  endedAt: string | null;
  stopped: boolean;
  step: ConversationStep;
}

export function terminalFacts(commands: readonly TerminalCommandRecord[], name: (id: string) => string): CommandFact[] {
  return commands.map(c => ({
    kind: 'terminal', commandId: c.commandId, by: c.enteredBy, agent: c.enteredBy === personPrincipal ? 'You' : name(c.enteredBy),
    startedAt: c.startedAt, endedAt: c.endedAt, stopped: false, step: terminalStep(c, name),
  }));
}

export function consoleFacts(commands: readonly ConsoleCommandRecord[], name: (id: string) => string): CommandFact[] {
  return commands.map(c => ({
    kind: 'console', commandId: c.commandId, by: c.by, agent: c.by === personPrincipal ? 'You' : c.by === 'operator' ? 'Operator' : name(c.by),
    startedAt: c.startedAt, endedAt: c.endedAt, stopped: c.state === 'stopped', step: consoleStep(c),
  }));
}

export function commandWork(turns: readonly GraphTurn[], commands: readonly CommandFact[], owners: readonly TerminalOwner[], now: number): GraphTurn[] {
  if (!commands.length) return [...turns];
  const conversationsOf = new Map<string, Set<string>>();
  for (const o of owners) if (o.principal) conversationsOf.set(o.principal, (conversationsOf.get(o.principal) ?? new Set()).add(o.conversationId));
  const added = new Map<GraphTurn, ConversationStep[]>(), groups: CommandFact[][] = [];
  const open = new Map<string, { group: CommandFact[]; last: number }>();
  const ordered = [...commands].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const command of ordered) {
    const mine = conversationsOf.get(command.by), at = time(command.startedAt) ?? now;
    const turn = mine && turns.find(t => {
      if (!mine.has(t.conversationId)) return false;
      const start = time(t.turn.startedAt) ?? time(t.turn.sentAt) ?? Infinity, end = time(t.turn.endedAt) ?? (t.turn.state === 'running' ? now : start);
      return at >= start - terminalWorkLimits.slackMs && at <= end + terminalWorkLimits.slackMs;
    });
    if (turn) { added.set(turn, [...added.get(turn) ?? [], command.step]); continue; }
    const run = open.get(command.by);
    const end = command.step.outcome === 'requested' ? now : time(command.endedAt) ?? at;
    if (run && at - run.last <= terminalWorkLimits.gapMs) { run.group.push(command); run.last = Math.max(run.last, end); continue; }
    const group = [command]; groups.push(group); open.set(command.by, { group, last: end });
  }
  const out = turns.map(t => {
    const steps = added.get(t);
    return steps ? { ...t, turn: { ...t.turn, steps: [...t.turn.steps, ...steps].sort((a, b) => a.at.localeCompare(b.at)) } } : t;
  });
  for (const group of groups) {
    const first = group[0]!, { by: who, agent, commandId, startedAt } = first;
    const steps = group.map(c => c.step), terminal = first.kind === 'terminal';
    const state = steps.some(s => s.outcome === 'requested') ? 'running'
      : steps.some(s => s.outcome === 'unknown') ? 'unknown'
      : terminal ? 'completed'
      : steps.some(s => s.failed || s.outcome === 'rejected') ? 'failed'
      : group.some(c => c.stopped) ? 'stopped' : 'completed';
    const last = group.reduce((latest, c) => (c.endedAt ?? c.startedAt) > latest ? c.endedAt ?? c.startedAt : latest, startedAt);
    const isPerson = who === personPrincipal || (!terminal && who === 'operator');
    const title = terminal ? 'Terminal' : 'Console';
    out.push({
      conversationId: terminal ? 'terminal:' + who : 'console:' + who + ':' + commandId,
      conversationTitle: isPerson ? title : agent + ' in the ' + title.toLowerCase(),
      agent, terminal: true, ...(!terminal && isPerson ? { person: true } : {}),
      turn: {
        id: terminal ? 'tg-' + commandId.slice(3) : 'cg-' + commandId, by: who,
        text: terminal ? 'Typed in the terminal' : steps.every(s => s.outcome === 'rejected') ? 'Could not start in the console' : 'Ran in the console',
        sentAt: startedAt, startedAt, endedAt: state === 'running' || state === 'unknown' ? null : last,
        state, model: null, stop: null, retry: null, result: null, problem: null, omitted: 0, steps,
      },
    });
  }
  return out;
}
