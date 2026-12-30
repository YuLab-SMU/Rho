import path from 'node:path';
import { ownerMetadata } from '../storage/metadata.js';
import type { RecordLayout } from '../storage/layout.js';
import { readAnnotationThreadCold, readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { peekDocument } from '@rho-workspace/plugin-documents';
import { readFigureIndexCold } from '@rho-workspace/plugin-figures';
import { ProjectPaths, readCapturedText } from '@rho-workspace/plugin-files';
import { readKernelHistory } from '@rho-workspace/plugin-kernel';

let agentPluginPromise: Promise<typeof import('@rho-workspace/plugin-agent') | null> | null = null;
const loadAgentPlugin = () => (agentPluginPromise ??= import('@rho-workspace/plugin-agent').catch(() => null));
import type { Conversations } from '../conversations.js';
import { sessionProducer } from '../session-identity.js';
import { externalWork, workAgent } from '../external-work.js';
import { listMcpAgentSessions, readMcpAgentSession } from '../mcp-agent-sessions.js';
import { readGrantBaselineDiffs } from '../grant-baselines.js';
import type { Plugins } from '../plugins.js';
import { projectNotesPath } from '../project-notes.js';
import type { RuntimeHosts } from '../runtime-hosts.js';
import type { Principal, Project } from '../state.js';
import type { PathScope } from '../work-graph.js';
import type { LiveProjectPorts } from './service.js';
import { extractPersonPerspective } from '../perspective.js';
import type { VisualLensService } from '../visual/service.js';

export interface UnifiedGraphPortsOptions {
  layout?: RecordLayout;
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
  const layout = options.layout ?? plugins?.records.get(project.id);
  const annotations = ownerMetadata(project.root, layout, 'annotations');
  const figuresMetadata = ownerMetadata(project.root, layout, 'figures');

  return {
    figuresMetadata,
    readFigureIndex: async () => readFigureIndexCold(project.root, figuresMetadata),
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
          const full = s.trashedAt ? null : await conversations.read(projectObj, {
            conversationId: s.conversationId,
            limit: Math.max(200, s.turns || 200),
          }).catch(() => null);
          if (!full && !s.trashedAt) continue;
          out.push({
            id: s.conversationId,
            title: s.agentTitle || s.title,
            agent: workAgent(s.client),
            principal: s.principal ?? null,
            sessionId: s.sessionId ?? null,
            producer: sessionProducer(s),
            trashed: !!s.trashedAt,
            turns: full?.turns ?? [],
            observation: full?.observation ?? null,
          });
        }
        return out;
      },
    } : {}),

    ...(!conversations && layout && layout.store.format >= 3 ? {
      readConversations: async () => layout.store.snapshot(() =>
        layout.store.ids('rho', 'conversation').sort().map(id => {
          const c = layout.conversations.load(id)!;
          const sessionId = c.acpSessionId ?? c.nativeSessionId ?? null;
          return { id, title: c.observation?.info?.title?.trim() || c.title || id,
            agent: workAgent(c.client ?? 'claude-code'), principal: c.principal ?? null,
            sessionId, producer: sessionProducer({ client: c.client, sessionId, origin: c.origin }),
            trashed: !!c.trashedAt, turns: c.trashedAt ? [] : c.turns, observation: c.observation ?? null };
        })),
    } : {}),
    readNotesBuffer: async () => {
      if (plugins) {
        const owners = plugins.project(project.root, project.id);
        if (owners.documents) {
          return owners.documents.peek(projectNotesPath);
        }
      }
      const paths = project.sources?.length ? new ProjectPaths(project.root, project.sources.map(s => ({ id: s.id, root: s.root, name: s.id }))) : undefined;
      return peekDocument(project.root, projectNotesPath, { paths, metadata: ownerMetadata(project.root, layout, 'documents') });
    },

    readKernelCells: async () => {
      // Query all retained cells from an already-open KernelHost (never truncating to read()'s
      // 200-cell display window), or fall back to Kernel's cold read-only history export.
      const existing = hosts?.existingKernel(project.id);
      if (existing) {
        return (await existing.retainedCells()).cells;
      }
      return (await readKernelHistory(project.root, layout?.notebookRecords)).cells;
    },

    commandLimits: { terminal: plugins?.config.terminal?.maxCommands,
      output: plugins?.config.terminal?.commandOutputBytes, console: plugins?.config.console?.maxRecords },
    readTerminalCommands: async () => hosts?.existingTerminal(project.id)?.retainedCommands() ?? null,
    readConsoleCommands: async () => hosts?.existingConsole(project.id)?.retainedCommands() ?? null,

    readExternalHarness: async ownedSourceIds => {
      if (plugins && !plugins.optional('agent')) return [];
      const agentMod = await loadAgentPlugin();
      if (!agentMod) return [];
      const listed = agentMod.listExternalSessions(project.root).sessions;
      const turns = [];
      for (const s of listed) {
        if (ownedSourceIds.has(s.id)) continue;
        const read = agentMod.readExternalSession(project.root, { session: s.id, limit: 200 });
        if (read) turns.push(...externalWork(read as any, project));
      }
      return turns;
    },

    ...((plugins || layout) && principals ? {
      readMcpSessions: async ({ ownedSourceIds, existingSessions, ownedConversationPrincipals, kernelCells, notesText }) => {
        if (plugins && !plugins.optional('agent')) return [];
        const granted = new Set(principals.filter(x => x.projectId === project.id && x.kind !== 'browser').map(x => x.id));
        const rec = plugins ? plugins.recordsFor(project.id) : layout;
        const activityEntries = rec ? rec.activity.read().entries.filter(e => granted.has(e.principal)) : [];
        const owners = plugins ? plugins.project(project.root, project.id) : null;
        const [coldAnnotations, resources, documents, baselineDiffs] = await Promise.all([
          owners
            ? owners.retainedAnnotations().catch(() => [])
            : annotations.readJson<any[]>(path.join(project.root, '.rho', 'plugins', 'annotations', 'state.json'), []).catch(() => []),
          owners
            ? owners.retainedResources().then(rs => rs.map(r => ({
                id: r.id,
                version: r.version,
                path: (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path ?? null,
              }))).catch(() => [])
            : Promise.resolve([]),
          owners ? owners.documentSummaries().catch(() => []) : Promise.resolve([]),
          readGrantBaselineDiffs(project.root).catch(() => ({ existingFiles: new Set<string>(), changedByPrincipal: new Map<string, string[]>() })),
        ]);
        const ctx = {
          projectId: project.id,
          principals,
          activityEntries,
          kernelCells,
          notesText,
          existingSessions,
          ownedConversationPrincipals,
          annotations: coldAnnotations,
          resources,
          documents,
          existingProjectFiles: baselineDiffs.existingFiles,
          grantChangedFiles: baselineDiffs.changedByPrincipal,
        };
        const summaries = listMcpAgentSessions(ctx);
        const turns = [];
        for (const s of summaries) {
          if (ownedSourceIds.has(s.id)) continue;
          const read = readMcpAgentSession({ ...ctx, session: s.id });
          if (read) turns.push(...externalWork(read as any, project));
        }
        return turns;
      },
    } : {}),

    readOpenNotes: async () => readOpenAnnotationSummaries(project.root, annotations),

    readOpenNoteThread: async (annotationId) => readAnnotationThreadCold(project.root, annotationId, annotations),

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

    ...(principals ? {
      readProjectPrincipals: async () => principals
        .filter(p => p.projectId === project.id && p.kind !== 'browser' && p.id !== 'operator')
        .map(p => ({
          id: p.id,
          ...(p.kind ? { kind: p.kind } : {}),
          projectId: p.projectId,
          ...(p.label ? { label: p.label } : {}),
          ...(p.client !== undefined ? { client: p.client } : {}),
          ...(p.conversationId ? { conversationId: p.conversationId } : {}),
          ...(p.added !== undefined ? { added: p.added } : {}),
        })),
    } : {}),
  };
}
