import { readAnnotationThreadCold, readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { peekDocument } from '@rho-workspace/plugin-documents';
import { ProjectPaths, readCapturedText } from '@rho-workspace/plugin-files';
import { readKernelHistory } from '@rho-workspace/plugin-kernel';

let consolePluginPromise: Promise<typeof import('@rho-workspace/plugin-console') | null> | null = null;
const loadConsolePlugin = () => (consolePluginPromise ??= import('@rho-workspace/plugin-console').catch(() => null));
let agentPluginPromise: Promise<typeof import('@rho-workspace/plugin-agent') | null> | null = null;
const loadAgentPlugin = () => (agentPluginPromise ??= import('@rho-workspace/plugin-agent').catch(() => null));
import type { Conversations } from '../conversations.js';
import { externalWork, workAgent } from '../external-work.js';
import type { Plugins } from '../plugins.js';
import { projectNotesPath } from '../project-notes.js';
import type { RuntimeHosts } from '../runtime-hosts.js';
import type { Principal, Project } from '../state.js';
import type { PathScope } from '../work-graph.js';
import type { LiveProjectPorts } from './service.js';
import { extractPersonPerspective } from '../perspective.js';
import type { VisualLensService } from '../visual/service.js';

export interface UnifiedGraphPortsOptions {
  // Optional live RhoService collaborators. When omitted (cold CLI), every port reads
  // the exact same owner-published cold state without waking any Host, kernel or Agent.
  plugins?: Plugins;
  hosts?: RuntimeHosts;
  conversations?: Conversations;
  principals?: readonly Principal[];
  visualLens?: VisualLensService;
  readColdAgentLabels?: () => Promise<Record<string, string>>;
}

// Single shared Work Graph port factory for HTTP (`graph.read`, `project.graph.read`),
// MCP (`rho_graph_read`), `<rho_work_state_digest>`, and cold CLI (`rho graph read|digest`).
// Eliminates online/offline/CLI drift and avoids reading private `.rho/plugins/*` layouts directly.
export function createProjectGraphPorts(
  project: PathScope & { id: string; name?: string },
  options: UnifiedGraphPortsOptions = {},
): LiveProjectPorts {
  const { plugins, hosts, conversations, principals, visualLens, readColdAgentLabels } = options;
  const projectObj = project as Project;

  return {
    ...(visualLens ? {
      readPersonPerspective: () => {
        const latest = visualLens.sessions.latest(project.id);
        return extractPersonPerspective(latest.record, latest.status.connected);
      },
    } : {}),
    ...(conversations ? {
      readConversations: async () => {
        const [active, trashed] = await Promise.all([
          conversations.list(projectObj, {}),
          conversations.list(projectObj, { trashed: true }),
        ]);
        const out = [];
        for (const s of [...active, ...trashed]) {
          const full = await conversations.read(projectObj, {
            conversationId: s.conversationId,
            limit: Math.max(200, s.turns || 200),
          }).catch(() => null);
          if (!full) continue;
          out.push({
            id: s.conversationId,
            title: s.agentTitle || s.title,
            agent: workAgent(s.client),
            principal: s.principal ?? null,
            sessionId: s.sessionId ?? null,
            trashed: !!s.trashedAt,
            turns: full.turns,
            observation: full.observation ?? null,
          });
        }
        return out;
      },
    } : {}),

    readNotesBuffer: async () => {
      if (plugins) {
        const owners = plugins.project(project.root, project.id);
        if (owners.documents) {
          const peeked = await owners.documents.peek(projectNotesPath).catch(() => null);
          return peeked ? { text: peeked.text, modifiedAt: peeked.modifiedAt } : null;
        }
      }
      const paths = project.sources?.length ? new ProjectPaths(project.root, project.sources.map(s => ({ id: s.id, root: s.root, name: s.id }))) : undefined;
      const peeked = await peekDocument(project.root, projectNotesPath, { paths }).catch(() => null);
      return peeked ? { text: peeked.text, modifiedAt: peeked.modifiedAt } : null;
    },

    readKernelCells: async () => {
      // Query all retained cells from an already-open KernelHost (never truncating to read()'s
      // 200-cell display window), or fall back to Kernel's cold read-only history export.
      const existing = hosts?.existingKernel(project.id);
      if (existing) {
        return (await existing.retainedCells().catch(() => ({ cells: [] }))).cells;
      }
      return (await readKernelHistory(project.root).catch(() => ({ cells: [] }))).cells;
    },

    readTerminalCommands: async () => {
      // Query all retained terminal commands in chronological order (up to maxCommands: 500)
      // without truncating to display paging or instantiating a TerminalHost.
      const existing = hosts?.existingTerminal(project.id);
      if (existing) {
        return existing.retainedCommands().catch(() => []);
      }
      const mod = await loadConsolePlugin();
      return mod ? mod.readTerminalCommandsCold(project.root).catch(() => []) : [];
    },

    readConsoleCommands: async () => {
      const existing = hosts?.existingConsole(project.id);
      if (existing) {
        return existing.retainedCommands().catch(() => []);
      }
      const mod = await loadConsolePlugin();
      return mod ? mod.readConsoleCommandsCold(project.root).catch(() => []) : [];
    },

    readExternalHarness: async (ownedSessionIds?: ReadonlySet<string>) => {
      if (plugins && !plugins.optional('agent')) return [];
      const agentMod = await loadAgentPlugin();
      if (!agentMod) return [];
      const owned = new Set<string>(ownedSessionIds ?? []);
      if (conversations) {
        const [activeConvs, trashedConvs] = await Promise.all([
          conversations.list(projectObj, {}),
          conversations.list(projectObj, { trashed: true }),
        ]);
        for (const c of [...activeConvs, ...trashedConvs]) {
          if (c.sessionId) owned.add(c.sessionId);
        }
      }
      const listed = agentMod.listExternalSessions(project.root).sessions;
      const turns = [];
      for (const s of listed) {
        if (owned.has(s.sessionId)) continue;
        const read = agentMod.readExternalSession(project.root, { session: s.id, limit: 200 });
        if (read) turns.push(...externalWork(read as any, project));
      }
      return turns;
    },

    readOpenNotes: async () => readOpenAnnotationSummaries(project.root),

    readOpenNoteThread: async (annotationId) => readAnnotationThreadCold(project.root, annotationId),

    readCapturedNotesText: async (resource) => readCapturedText(project.root, resource),

    readAgentLabels: async () => {
      if (principals) {
        const labels: Record<string, string> = {};
        for (const principal of principals) {
          if (principal.projectId === project.id && principal.label) {
            labels[principal.id] = principal.label;
          }
        }
        return labels;
      }
      return readColdAgentLabels ? readColdAgentLabels() : {};
    },
  };
}
