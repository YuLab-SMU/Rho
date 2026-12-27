import type { WorkspaceSnapshot } from './browser.js';
import type { RhoOutput } from './contracts/contract.generated.js';
import type { ConversationStep, ConversationTurn } from './conversation-presentation.js';
import { projectPath, type GraphTurn, type PathScope } from './work-graph.js';

export const MCP_SESSION_WHERE = 'Rho CLI / MCP';

type Summary = RhoOutput<'agent.sessions.list'>['sessions'][number];
type Owned = NonNullable<WorkspaceSnapshot['conversations']>[number];
type Read = RhoOutput<'agent.sessions.read'>;
export interface WorkSession {
  id: string; title: string; agent: string; state: string; lastAt: string; version: string;
  origin?: { producer: string; where: string; mode?: 'native' | 'context-fork' } | null;
  owned?: Owned; external?: Summary;
}
export function workAgent(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower === 'dsh' || lower === 'deepseek-harness' || lower === 'deepseek-harness-acp') return 'DeepSeek Harness';
  if (lower === 'codex' || lower === 'codex-acp') return 'Codex';
  if (lower === 'claude-code' || lower === 'claude-acp' || lower === 'claude-agent-acp') return 'Claude Code';
  if (lower === 'antigravity' || lower === 'antigravity-acp' || lower === 'agy') return 'Antigravity';
  if (lower === 'opencode' || lower === 'opencode-acp') return 'OpenCode';
  if (lower === 'workbuddy' || lower === 'workbuddy-acp') return 'WorkBuddy';
  if (lower === 'hermes' || lower === 'hermes-acp' || lower === 'hermes-agent') return 'Hermes Agent';
  if (lower === 'gemini-cli' || lower === 'gemini-acp') return 'Gemini CLI';
  if (lower === 'qwen-code' || lower === 'qwen-acp') return 'Qwen Code';
  if (lower === 'kimi-cli' || lower === 'kimi-code') return 'Kimi CLI';
  if (lower === 'acp') return 'Agent';
  return name;
}

/** Canonical Agent display/icon name for a Rho-owned conversation across Sidebar, Agent page, and Switcher. */
export function conversationAgentName(c: { client: string; backend?: string | null; adapter?: { name: string } | null; origin?: { producer: string } | null }): string {
  if (c.client === 'codex') return 'Codex';
  if (c.client === 'claude-code') return 'Claude Code';
  if (c.client === 'acp') {
    if (c.adapter?.name) return workAgent(c.adapter.name);
    if (c.backend === 'acp:opencode') return 'OpenCode';
    if (c.backend === 'acp:antigravity') return 'Antigravity';
    if (c.backend?.startsWith('acp:')) return workAgent(c.backend.slice(4));
    if (c.origin?.producer) return workAgent(c.origin.producer);
    return 'ACP Agent';
  }
  return workAgent(c.client);
}

// A native session continued here is one session, not an outside copy beside a Rho copy.
// Trashed conversations do not reappear through their native records.
export function workSessions(owned: readonly Owned[], outside: readonly Summary[]): WorkSession[] {
  return [...owned.filter(c => !c.trashedAt).map(c => ({ id: c.conversationId, title: c.agentTitle || c.title, agent: conversationAgentName(c), origin: c.origin ?? null, state: c.state, lastAt: c.lastAt, version: String(c.version), owned: c })),
    ...outside.filter(s => !s.conversationId).map(s => ({ id: s.id, title: s.title, agent: workAgent(s.producer), origin: null, state: s.state, lastAt: s.lastAt, version: [s.sourceCursor, s.lastAt, s.state].join(':'), external: s }))]
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

// The cards of work in progress, one per conversation of an Agent, whichever way Rho came to know
// it: the conversation in the Agent panel, the session the Agent keeps in its own files
// (external-session), the same session seen while another window runs it (external-acp) and its
// activity kept by the Host (native-transcript) are one conversation, joined by the Agent's own
// producer and session id. open names the conversation a card opens in the Agent panel, when there is one.
// A conversation of the Agent panel has a card while it answers or waits for a choice; boarded,
// the answer board already shows it answering, so only a waiting choice is repeated.
type WorkRead = RhoOutput<'project.work.read'>['sessions'][number];
export function workCards(sessions: readonly WorkRead[], boarded: boolean): Array<{ session: WorkRead; open?: string }> {
  // All rows come from one project.work.read. Its agent field is a producer
  // code, except for generic ACP rows with no identified native producer.
  const key = (s: WorkRead) => s.agent && s.agent !== 'acp' && s.sessionId ? JSON.stringify([s.agent, s.sessionId]) : null;
  const ids = (source: string) => new Map(sessions.flatMap(s => {
    const id = key(s);
    return s.source === source && id ? [[id, s] as const] : [];
  }));
  const kept = ids('external-session'), seen = ids('external-acp');
  const here = new Set(sessions.filter(s => s.conversationId).map(key));
  return sessions.flatMap(session => {
    const native = key(session);
    if (session.conversationId) return (session.pendingPermissions ?? 0) > 0 || (!boarded && session.state === 'running') ? [{ session, open: session.conversationId }] : [];
    if (native && here.has(native)) return [];
    if (session.source === 'external-session') return native && seen.has(native) ? [] : [{ session, open: session.id }];
    if (session.source === 'native-transcript' && native && (seen.has(native) || kept.has(native))) return [];
    return [{ session, open: native ? kept.get(native)?.id : undefined }];
  });
}

const json = (text: string): Record<string, any> | null => { try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
export function commandDetail(tool: { name: string; detail: string }) {
  const input = tool.name === 'Bash' && tool.detail.startsWith('{') ? json(tool.detail) : null;
  return typeof input?.command === 'string' ? { command: input.command, purpose: typeof input.purpose === 'string' ? input.purpose : '' } : null;
}
const bytes = (text: string) => new TextEncoder().encode(text).length;
const rhoCall = (name: string) => name === 'kernel.run' || /^mcp__?[\w.-]+__?rho_call$/.test(name);
export function externalTurnAt(turn: Read['turns'][number], at: number | null): Read['turns'][number] | null {
  if (at === null) return turn;
  if (Date.parse(turn.at) > at) return null;
  if (turn.endedAt && Date.parse(turn.endedAt) <= at) return turn;
  return { ...turn, state: 'running', endedAt: undefined, reply: '', results: [], messages: turn.messages.filter(m => Date.parse(m.at) <= at),
    tools: turn.tools.filter(t => Date.parse(t.at) <= at).map(t => ({ ...t, output: '', exitCode: undefined, outcome: t.outcome === 'requested' ? 'requested' : 'unknown' })) };
}
// A bounded tool reply can end in the middle of a cell's large plot. Only its complete,
// identifying prefix is read in that case; no outcome or omitted output is filled in.
function cellOf(name: string, detail: Record<string, any> | null, output: string): string | null {
  if (!rhoCall(name) || typeof detail?.code !== 'string' || !['r', 'python'].includes(detail?.language)) return null;
  const cell = json(output)?.value?.cell;
  if (cell?.changeId === detail.changeId && /^k-[a-f0-9]+$/.test(cell?.cellId)) return cell.cellId;
  const prefix = /^\s*\{\s*"apiVersion"\s*:\s*"2\.0"\s*,\s*"ok"\s*:\s*true\s*,\s*"value"\s*:\s*\{\s*"cell"\s*:\s*\{\s*"cellId"\s*:\s*"(k-[a-f0-9]+)"\s*,\s*"changeId"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(output);
  return prefix && JSON.parse(prefix[2]) === detail.changeId ? prefix[1] : null;
}

// Presentation only: original native session/turn/call identities stay intact. This is never
// persisted or submitted as a Rho conversation. No native action becomes a managed run.
export function externalWork(read: Read, project: PathScope & { id: string }): GraphTurn[] {
  return read.turns.map(t => {
    const cells: string[] = [];
    const steps: ConversationStep[] = t.tools.map(tool => {
      const input = json(tool.detail), cell = cellOf(tool.name, input, tool.output)
        ?? (tool.name === 'kernel.run' && /^k-[a-f0-9]+$/.test(tool.id) ? tool.id : null);
      if (cell) cells.push(cell);
      // A shell invocation remains a Bash step. The matching CLI receipt can also
      // identify its Notebook output without inventing a second kernel operation.
      if (read.session.producer === 'workbuddy' && tool.name === 'Bash' && tool.outcome === 'returned'
        && typeof input?.kernelCellId === 'string' && /^k-[a-f0-9]{16}$/.test(input.kernelCellId)) cells.push(input.kernelCellId);
      const fileTool = /^(?:read|read_file|view_file|read_image|view_image|write|write_file|write_to_file|edit|edit_file|replace_file_content|multi_replace_file_content|apply_patch)$/i.test(tool.name);
      const candidate = input?.file_path ?? input?.path ?? input?.Path ?? input?.TargetFile ?? input?.AbsolutePath ?? input?.FilePath ?? (fileTool ? tool.paths[0] : null);
      const location = typeof candidate === 'string' ? projectPath(candidate, project) : null;
      const toolName = /^(?:read_image|read_file|view_file)$/i.test(tool.name) ? 'read'
        : /^(?:write_file|write_to_file)$/i.test(tool.name) ? 'write'
        : /^(?:edit_file|replace_file_content|multi_replace_file_content)$/i.test(tool.name) ? 'edit'
        : tool.name;
      return { kind: 'tool', id: tool.id, at: tool.at, tool: cell ? 'mcp__rho__rho_call' : toolName,
        // Older native projections kept the call time but not the result time. Do not
        // invent a duration or show that result before the cut which retained it.
        outcomeAt: t.endedAt ?? read.session.observedAt,
        ...(cell || tool.name === 'kernel.run' ? { operation: 'kernel.run' } : {}),
        ...(fileTool ? { detail: location ?? '' } : { detail: typeof input?.command === 'string' ? input.command : typeof input?.CommandLine === 'string' ? input.CommandLine : tool.detail }),
        ...(input?.purpose && typeof input.purpose === 'string' ? { purpose: input.purpose } : {}),
        outcome: tool.outcome === 'failed' ? 'returned' : tool.outcome, ...(tool.outcome === 'failed' ? { failed: true } : {}),
        ...(tool.exitCode !== undefined ? { exitCode: tool.exitCode } : {}),
        ...(tool.output ? { output: { text: tool.output, bytes: bytes(tool.output), lines: tool.output.split('\n').length, cut: t.omittedChars > 0 } } : {}) };
    });
    for (const m of t.messages) steps.push({ kind: 'text', at: m.at, text: m.text });
    if (t.reply) steps.push({ kind: 'text', at: t.endedAt ?? read.session.lastAt, text: t.reply });
    steps.sort((a, b) => a.at.localeCompare(b.at));
    const turn: ConversationTurn = { id: t.id, by: read.session.producer, text: t.prompt, sentAt: t.at, startedAt: t.at, endedAt: t.endedAt ?? null,
      state: t.state, model: null, stop: null, retry: null, result: null, problem: null, steps, omitted: t.omittedTools + t.omittedChars,
      // This observation did not watch the disk during the turn. Today's mtime is not a
      // historical file-change observation.
      files: { changed: [], omitted: 0, partial: false } };
    const results = new Map<string, NonNullable<GraphTurn['reportedResults']>[number]>();
    for (const r of t.results) {
      const path = projectPath(r.path, project); if (!path) continue;
      const exact = r.projectId === project.id && /^[a-f0-9]{64}$/.test(r.id ?? '') && /^[a-f0-9]{64}$/.test(r.version ?? '');
      results.set(path, { path, at: t.endedAt ?? read.session.observedAt, ...(exact ? { resource: { id: r.id!, version: r.version! } } : {}) });
    }
    // Links in the final answer are reported results, not observations of file writes.
    for (const m of t.reply.matchAll(/!?\[[^\]\n]*\]\((?:<([^>]+)>|([^\s)]+))\)/g)) {
      const path = projectPath(m[1] ?? m[2], project);
      if (path && /\.[A-Za-z0-9]{1,8}$/.test(path) && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !results.has(path)) results.set(path, { path, at: t.endedAt ?? read.session.observedAt });
    }
    return { conversationId: read.session.id, conversationTitle: read.session.title, agent: workAgent(read.session.producer), turn,
      ...(read.session.sessionId ? { sessionId: read.session.sessionId } : {}),
      ...(read.session.where ? { where: read.session.where } : {}),
      external: true, ...(read.session.subagent ? { subagent: true } : {}), ...(read.session.agentRole ? { agentRole: read.session.agentRole } : {}), kernelCells: cells, reportedResults: [...results.values()].slice(0, 64) };
  });
}
