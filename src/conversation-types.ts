import type { ConversationStep, AgentPermission, CodexAcpOptions, ClaudeAcpOptions, SessionObservation, ConfigOption, ClaudeAcpConversation, AgentConversation } from '@rho-workspace/plugin-agent/conversation';
import type { TurnEvidence, CapturePort } from './evidence-capture.js';
import type { FileDescription, Spend, Cost, Strategy } from './file-describer.js';
import type { UiContext, UiLocation } from './ui-context.js';
import type { Command } from './agent-commands.js';
import type { DescribePolicy } from './agent-preferences.js';
import type { Project } from './state.js';
import type { ConversationDelta } from './observation.js';
import { ProjectWriteBarrier } from './project-write-barrier.js';

export const conversationLimits = {
  // Per-message interface observations: omit and count extra views; refuse an
  // observation still larger than the byte budget before sending the message.
  maxUiContextBytes: 16384, maxUiContextViews: 32,
  // Conversations kept per project, not counting the trash; starting or restoring another is
  // refused. The trash keeps as many again; past that, moving one there is refused.
  maxConversations: 64,
  // Deleted conversations remembered by request identity, so repeating the request that
  // started one is refused rather than started again; past this the oldest are forgotten.
  maxDeleted: 256,
  // Messages kept per conversation; sending another is refused.
  maxTurns: 200,
  // A person's decisions kept on one answer, each superseding the one before; past this one more is refused.
  maxDecisions: 32,
  // One message from the person, in UTF-8 bytes.
  maxMessageBytes: 16384,
  // One conversation record on disk; past it, new messages are refused.
  maxRecordBytes: 8388608,
  // Original final text is stored separately only on request, never raw Agent frames.
  maxArchivedAnswerBytes: 2 * 1024 * 1024, maxProjectAnswerBytes: 16 * 1024 * 1024, maxArchivedAnswers: 128,
  // Oversized projections omit display fields. Activity, the latest answer
  // and permissions reserve disjoint JSON budgets, including separators.
  maxObservationBytes: 524288,
  maxTurnBytes: 352 * 1024, maxActivityBytes: 192 * 1024, maxAnswerBytes: 128 * 1024, maxPermissionBytes: 32 * 1024,
  maxMetadataBytes: 384 * 1024, maxTextBytes: 65536,
  // Protected resource: first-turn continuation prompt when a lost native session restarts.
  // Exceeding this budget keeps P0 (original goal + latest exchange) and P1 (compact changed files),
  // drops oldest middle exchanges, and appends a `rho_graph_read` drill-down pointer.
  maxContinuationBytes: 12_000,
  // Messages being answered at once by this service; another is refused until one ends.
  maxRunning: 4,
  // Owned connections, including idle ones; evict an idle connection or refuse.
  maxConnections: 4, idleMs: 300000, connectTimeoutMs: 60000,
  // Permission requests kept per message; later requests are declined.
  maxPermissions: 32,
  // Claude Code's own step limit (--max-turns) for one message. None unless configured: a long
  // analysis stopped at 64 steps midway (P3, 2026-11-02), and the person stops a message at will.
  maxAgentTurns: undefined as number | undefined,
  // One message's wall time; past it cancellation is requested, then confirmed or unknown. None
  // unless configured, for the same reason.
  turnWallMs: undefined as number | undefined,
  // Optional prompt stdout quota. A large record is projected or drained.
  // Unframed data past maxDrainBytes or a stalled partial line ends the pipe.
  maxOutputBytes: undefined as number | undefined | null, maxLineBytes: 4194304,
  maxProjectionLineBytes: 64 * 1024 * 1024, maxDrainBytes: 128 * 1024 * 1024, partialFrameIdleMs: 60000,
  maxPendingRequests: 32, maxPendingBytes: 8388608, maxWriteBytes: 8388608, maxWriteMessages: 128, maxTransportBytes: 96 * 1024 * 1024, maxStderrBytes: 4096,
  // Between asking a process to stop and forcing it.
  stopGraceMs: 5000,
  // Settings chosen for one Agent or one conversation, and the length of one chosen value;
  // more are refused.
  maxChoices: 12, maxChoiceChars: 512,
  // ACP Agents the person adds in Rho, kept in this service's Agent settings and offered in every
  // project; adding another is refused until one is removed.
  maxAddedAgents: 16,
  // Server-learned per-model effort constraints kept in Agent settings; past this the oldest
  // updated entries are evicted so the settings file stays bounded.
  maxEffortConstraints: 64,
  // Files compared on disk before and after a message, to record which changed during it; past
  // this many the comparison stops and the record says it is partial. Changes kept per message;
  // more are counted.
  maxComparedFiles: 20000, maxChangedFiles: 200, maxCaptureFiles: 64, maxCaptureBytes: 33554432, maxSnapshotBytes: 8388608, maxCaptureConcurrent: 2
};
type StopReason = 'person' | 'closing' | 'wall-limit' | 'output-limit' | 'line-limit' | 'identity';
// A tool step also keeps when it started (see observe); its `at` is its latest report.
export type Step = ConversationStep & { startedAt?: string; seq?: number; gap?: boolean; outputOmitted?: boolean };
export interface Permission extends AgentPermission { state: 'pending' | 'selected' | 'cancelled'; selected?: string; delivery?: 'unknown' }
export interface ConversationConfig { settingsFile?: string; backend?: 'claude-acp' | 'codex-acp' | 'claude-cli' | 'acp'; acpCommand?: { file: string; args: string[] }; codex?: string; codexAcp?: Omit<CodexAcpOptions, 'cwd' | 'mcpServers' | 'limits' | 'sessionId' | 'codex' | 'observation' | 'observe'>; claudeAcp?: Omit<ClaudeAcpOptions, 'cwd' | 'mcpServers' | 'limits' | 'sessionId' | 'claude' | 'observation' | 'observe'> }
export interface Turn {
  id: string; changeId: string; requestDigest: string; by: string; text: string; sentAt: string;
  state: 'running' | 'completed' | 'failed' | 'stopped' | 'unknown'; startedAt: string | null; endedAt: string | null; pid: number | null; model: string | null;
  stop: { requestedAt: string; by: string; reason: StopReason } | null; exit: { code: number | null; signal: string | null } | null;
  saveFailed?: boolean; structureRevision?: number; nextStepSeq?: number;
  answerSeq?: number; answerStatus?: 'partial' | 'missing' | 'progress' | 'complete' | 'candidate' | 'absent' | 'empty';
  keepAnswer?: boolean;
  answerArchive?: { state: 'saved' | 'capacity' | 'unavailable' | 'incomplete'; bytes?: number; sha256?: string };
  answerRange?: { headBytes: number; tailBytes: number; originalBytes?: number; reason: 'transport' | 'capacity' | 'both' };
  folded?: { first: number; last: number; count: number };
  activityFiles?: { path: string; seq: number }[];
  referencesPartial?: boolean;
  losses?: Partial<Record<'tool' | 'answer' | 'observation' | 'permission' | 'output', number>>;
  descriptionsPartial?: boolean;
  steps: Step[]; omitted: number; retry: { attempt: number | null; of: number | null; status: number | null; at: string } | null;
  result: { isError: boolean; kind: string | null; reason: string | null; steps: number | null; durationMs: number | null; costUsd: number | null; message: string | null } | null;
  problem: string | null; permissions?: Permission[];
  // Project files that changed on disk between the message's start and end, compared by time and
  // size. It says what changed meanwhile, not what made the change.
  files?: { changed: FileChange[]; omitted: number; partial: boolean };
  evidence?: TurnEvidence;
  // What the files it wrote hold, read while it ran (see file-describer.ts); files past the
  // limit are counted.
  descriptions?: FileDescription[]; descriptionsOmitted?: number; descriptionSpend?: Spend;
  contexts?: string[];
  uiContext?: UiContext;
  decisions?: Decision[];
  // Optional bounded prior-context prompt prepended once on Turn 1 when continuing an external
  // session via cross-runtime `context-fork` (never re-sent as a new turn identity).
  contextSeed?: string;
  // An Agent session that has gone leaves the messages Rho kept. The next message then runs in a
  // new session told what was said before, and the turn says which session it replaced.
  continued?: { at: string; earlier: string };
  // An explicit new message linked to a previous, confirmed Agent limit.
  continuationOf?: string;
}
// The person's word on an answer: use it, or it needs changes and why. It holds for the file
// versions this message kept when it was given, and says nothing of later versions. Optional
// `basis` separates accepting because checks passed (`verified`) from endorsing the underlying
// reasoning (`understood`); optional `falsifier` records what would change the person's mind.
// Each new decision supersedes the one before; none is removed.
export type DecisionBasis = 'verified' | 'understood';
export interface Decision { changeId: string; requestDigest: string; decision: 'accepted' | 'needs-changes'; basis?: DecisionBasis | null; note: string | null; falsifier?: string | null; by: string; at: string; supersedes: string | null; results: Array<{ path: string; resource: { id: string; version: string } }> }
export interface FileChange { path: string; change: 'added' | 'modified' | 'removed'; modifiedAt: string | null; bytes: number | null }
export interface Disk { files: Map<string, { modified: number; bytes: number }>; partial: boolean }
export interface Conversation {
  format: 1 | 2; backend?: Backend | 'claude-cli'; acpSessionId?: string; adapter?: { name: string; version?: string }; protocolVersion?: number; id: string; changeId: string; requestDigest: string; createdAt: string; createdBy: string; updatedAt: string; version: number;
  client: 'claude-code' | 'codex' | 'acp'; nativeSessionId: string | null; confirmed: boolean; principal: string | null; title: string; turns: Turn[];
  observation?: SessionObservation;
  // The person's choices among the settings this conversation's Agent offers, applied each
  // time its session is opened.
  config?: Choices;
  // Moved to the trash by the person: kept whole, not listed with the project's conversations,
  // and not continued until restored.
  trashedAt?: string | null; trashedBy?: string | null;
  // The Agent session this conversation continues, started outside Rho, and the session it
  // copies when it continues a copy (ACP session/fork) until its own session exists.
  origin?: { producer: string; sessionId: string; where: string; copy: boolean; mode?: 'native' | 'context-fork' }; forkFrom?: string;
  // The command an ACP Agent other than Claude Code or Codex was started with, kept so the same
  // Agent continues the conversation whatever is added, removed or named at a later start.
  acpCommand?: Command;
  // Byte/turn watermark of the Agent's own session file as last seen when a turn settled in Rho.
  // Replaces the 5s wall-clock heuristic so concurrent/rapid edits in another window are detected
  // immediately while mtime-only touches without byte/turn growth do not falsely tear down drivers.
  nativeWatermark?: { bytes: number; turns?: number; lastAt: string };
}
// An Agent Rho starts: Claude Code or Codex through their adapters, the ACP command named when
// this service started ('acp'), or an ACP Agent the person added in Rho ('acp:' and a name).
export type Backend = 'claude-acp' | 'codex-acp' | 'acp' | `acp:${string}`;
// An ACP Agent the person added: its name, the command Rho starts and when it was added.
export interface AddedAgent { backend: `acp:${string}`; name: string; command: Command; addedAt: string }
export type Choices = Record<string, string | boolean>;
// What one Agent offered when a session last opened without the person's choices: a check
// (an explicit action that starts the Agent and sends nothing) or a conversation's first session.
export interface Offered { at: string; source: 'check' | 'conversation'; adapter: { name: string; version?: string } | null; options: ConfigOption[]; omitted: number }
// Effort levels learned from server/gateway validation errors for a specific (backend, model) pair.
export interface LearnedEffortConstraint { allowed?: string[]; rejected?: string[]; updatedAt: string }
// The person's Agent and settings for new conversations, kept by this service for every project.
// `describe`: whether a model describes the files a message writes (on unless switched off).
export interface AgentSettings { format: 1; version: number; updatedAt: string | null; backend: Backend | null; choices: Partial<Record<Backend, Choices>>; offered: Partial<Record<Backend, Offered>>; effortConstraints?: Record<string, LearnedEffortConstraint>; describe?: { enabled: boolean; policy?: DescribePolicy }; added?: AddedAgent[] }
export const blankSettings = (): AgentSettings => ({ format: 1, version: 0, updatedAt: null, backend: null, choices: {}, offered: {} });
type AcpDriver = Pick<ClaudeAcpConversation, 'configure' | 'inspect' | 'connected'>;
export const acpDriver = (driver: AgentConversation | undefined): driver is AgentConversation & AcpDriver => !!driver && 'configure' in driver;
export interface Summary {
  conversationId: string; changeId: string; requestDigest: string; title: string; client: string; principal: string | null; createdAt: string; updatedAt: string; version: number; turns: number; state: string; lastAt: string;
  // What a list shows without reading each record: the Agent's own name for the session, the
  // Agent and its adapter, the last model, the person's choices, what the session reported
  // using and costing, its session identity and whether it is in the trash.
  listed?: 1 | 2; turnLimit?: boolean; waitingPermission?: boolean; backend?: string; agentTitle?: string | null; adapter?: { name: string; version?: string } | null; model?: string | null; config?: Choices;
  usage?: { used: number; size: number; cost: { amount: number; currency: string } | null } | null; costUsd?: number | null; sessionId?: string | null; trashedAt?: string | null;
  origin?: { producer: string; where: string; copyOf?: string; mode?: 'native' | 'context-fork' } | null;
}
export interface Index { format: 1; conversations: Summary[]; deleted?: Array<{ conversationId: string; changeId: string; requestDigest: string; deletedAt: string; deletedBy: string }> }
export interface Live { project: Project; conversation: Conversation; turn: Turn; controller: AbortController; stop(reason: StopReason, by: string): void; done: Promise<void>; before?: Disk | null; captures?: Promise<void>[]; attempts?: number; seen?: Map<string, string>; tried?: Set<string>;
  // Describing the files it writes: the check under way, when each file was last given to the
  // model, how many times the model was asked, what a model is given of each file, and the
  // files counted past the limit.
  describing?: Promise<void>; asked?: Map<string, number>; calls?: number; shown?: Map<string, { version: string; excerpt: string; textual: boolean }>; uncounted?: Set<string>;
  // The model that wrote the first sentence when the conversation named none, and why its
  // figures are no longer sent as images.
  describer?: string; noImages?: string }
export interface ConversationPorts {
  records(project: Project): import('./storage/conversation.js').ConversationRecords;
  // The project's Agent grant for this conversation, written to a private connection file.
  grant(project: Project, conversation: { id: string; title: string; client: string }): Promise<{ file: string; principal: string }>;
  delta?(project: Project, change: ConversationDelta): boolean;
  turnSettled?(project: Project, conversationId: string): Promise<void>;
  // Local Claude Code plugin directories a Claude session loads: skills and hooks of the selected plugins.
  claudePlugins?(project: Project, options?: { hasUiContext?: boolean }): Promise<string[]>;
  // Pre-seed high-frequency authorized contracts (kernel.run / open annotation replies) into the
  // project+profile MCP knowledge cache before launching a managed Agent session.
  preseedContracts?(project: Project, principalId: string): Promise<Record<string, string>>;
  // Bounded `<rho_work_state_digest>` summary of project work lines and stale claims for session orientation.
  workDigest?(project: Project, preseededContracts?: Record<string, string>): Promise<string>;
  capture?: CapturePort;
  context?(project: Project, contextId: string): Promise<unknown>;
  uiContext?(project: Project, location: UiLocation, limits: typeof conversationLimits): Promise<UiContext>;
  // One sentence on what a file holds, from the model the conversation's Agent uses, and what
  // models.dev lists about that model.
  describe?(project: Project, request: DescribeRequest): Promise<{ text: string; model: string | null; cost: Cost }>;
  // Optional override/test port for inline Notebook AI code generation & suggestions.
  codeAssist?(project: Project, request: import('./conversation/code.js').CodeAssistRequest): Promise<import('./conversation/code.js').CodeAssistResult>;
  // Optional override/test port for read-only local AI organization of sticky note intents.
  stickyIntent?(project: Project, request: import('./conversation/sticky-intent.js').StickyIntentRequest): Promise<import('./conversation/sticky-intent.js').StickyIntentResult>;
  modelFacts?(model: string): Promise<{ images: boolean; listed: string } | null>;
  // Whether the project's live R and Python sessions are selected, which the session is told about.
  notebook?(): boolean;
  // Whether at least one live browser tab is currently connected to this project (gates background LLM file descriptions).
  hasLiveBrowser?(projectId: string): boolean;
  // Shared project-level write barrier with RhoService so conversation writes and workspace.restore
  // serialize on one lock/epoch authority without duplicating separate Map queues.
  barrier?: ProjectWriteBarrier;
  // The Agent's own record of this session: a live process holding it open (a terminal, an editor,
  // the Agent's own app, or Rho's own connection), when it last changed, and its byte/turn watermark.
  nativeSession?(project: Project, producer: 'claude-code' | 'codex', sessionId: string): Promise<{ open: { where: string; since?: string; pid?: number } | null; lastAt: string; bytes?: number; turns?: number } | null>;
}
// A session started elsewhere that this conversation continues: in place, as an ACP fork copy,
// or as an explicit cross-runtime context-fork when the original surface has no native ACP resume.
export interface ContinueSession {
  producer: 'claude-code' | 'codex' | 'dsh' | 'opencode' | 'antigravity';
  sessionId: string;
  externalId?: string;
  title: string;
  where: string;
  copy: boolean;
  mode?: 'native' | 'context-fork';
  backend?: Backend;
  command?: Command;
  contextSeed?: string;
}
export interface DescribeRequest {
  path: string; facts: string; request: string; model: string | null; strategy: Strategy;
  excerpt?: string; context?: string; image?: { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: Buffer };
}
