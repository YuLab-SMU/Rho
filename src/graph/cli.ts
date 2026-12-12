import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { WorkLayersService } from './service.js';
import { createProjectGraphPorts } from './ports.js';
import { foundationPaths } from '../foundation.js';
import { running } from '../running.js';
import { warnIfStaleService } from '../background.js';

interface DiscoveredProject {
  id: string;
  name: string;
  root: string;
  sources?: Array<{ id: string; root: string }>;
  stateDir: string;
}

async function discoverProjectRecord(folder: string, explicitStateDir?: string): Promise<DiscoveredProject | null> {
  const candidates = new Set<string>();
  if (explicitStateDir) candidates.add(path.resolve(explicitStateDir));
  for (const note of await running()) candidates.add(path.resolve(note.stateDirectory));
  candidates.add(path.resolve(foundationPaths().state));

  for (const stateDir of candidates) {
    const projects = await fs.readFile(path.join(stateDir, 'projects.json'), 'utf8')
      .then(text => JSON.parse(text) as Array<{ id?: unknown; name?: unknown; root?: unknown; sources?: unknown }>)
      .catch(() => null);
    if (!Array.isArray(projects)) continue;
    let best: DiscoveredProject | null = null;
    for (const item of projects) {
      if (typeof item?.root !== 'string' || typeof item?.id !== 'string') continue;
      const itemRoot = item.root;
      const root = await fs.realpath(itemRoot).catch(() => path.resolve(itemRoot));
      const matches = folder === root || folder.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
      if (!matches) continue;
      if (!best || root.length > best.root.length) {
        const sources = Array.isArray(item.sources)
          ? item.sources.filter((s): s is { id: string; root: string } => Boolean(s && typeof (s as any).id === 'string' && typeof (s as any).root === 'string'))
          : undefined;
        best = {
          id: item.id,
          name: typeof item.name === 'string' && item.name ? item.name : path.basename(root),
          root,
          ...(sources?.length ? { sources } : {}),
          stateDir,
        };
      }
    }
    if (best) return best;
  }
  return null;
}

async function readColdAgentLabels(stateDir?: string, projectId?: string): Promise<Record<string, string>> {
  const file = path.join(stateDir ? path.resolve(stateDir) : foundationPaths().state, 'principals.json');
  try {
    const principals = JSON.parse(await fs.readFile(file, 'utf8')) as Array<{ id?: string; label?: string; projectId?: string }>;
    const labels: Record<string, string> = {};
    for (const p of Array.isArray(principals) ? principals : []) {
      if (typeof p?.id === 'string' && typeof p?.label === 'string' && p.label) {
        if (!projectId || !p.projectId || p.projectId === projectId) {
          labels[p.id] = p.label;
        }
      }
    }
    return labels;
  } catch {
    return {};
  }
}

export const graphCliUsage = `Inspect a project's layered work graph or emit a bounded SessionStart digest without starting any runtime:
  rho graph digest [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--max-tokens 350] [--json] [--hook-json]
  rho graph read [PROJECT_FOLDER] [--project FOLDER] [--state-dir DIR] [--mode overview|node|support|search] [--node ID] [--claim ID] [--path FILE] [--query TEXT] [--before ISO] [--limit 50] [--cursor TOKEN]
`;

export async function graphCli(args: string[]): Promise<number> {
  const sub = args[0] && !args[0].startsWith('-') ? args[0] : 'digest';
  const rest = args[0] && !args[0].startsWith('-') ? args.slice(1) : args;
  const fail = (code: number, msg: string) => {
    process.stderr.write(msg.trimEnd() + '\n');
    return code;
  };

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        project: { type: 'string' },
        'state-dir': { type: 'string' },
        'max-tokens': { type: 'string' },
        mode: { type: 'string' },
        node: { type: 'string' },
        claim: { type: 'string' },
        path: { type: 'string' },
        query: { type: 'string' },
        before: { type: 'string' },
        limit: { type: 'string' },
        cursor: { type: 'string' },
        json: { type: 'boolean' },
        'hook-json': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    return fail(2, (err instanceof Error ? err.message : String(err)) + '\n\n' + graphCliUsage);
  }

  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(graphCliUsage);
    return 0;
  }
  if (!['digest', 'read'].includes(sub)) {
    return fail(2, `Unknown graph subcommand "${sub}". Use "digest" or "read".\n\n` + graphCliUsage);
  }

  const rawFolder = values.project ?? positionals[0] ?? process.cwd();
  const folder = await fs.realpath(path.resolve(rawFolder)).catch(() => null);
  if (!folder) return fail(1, `Project folder does not exist: ${rawFolder}`);
  const discovered = await discoverProjectRecord(folder, values['state-dir']).catch(() => null);
  if (!values['hook-json'] && discovered) await warnIfStaleService(discovered.stateDir).catch(() => {});

  const service = new WorkLayersService();
  try {
    const project = discovered
      ? { id: discovered.id, root: discovered.root, name: discovered.name, ...(discovered.sources ? { sources: discovered.sources } : {}) }
      : { id: 'cli:' + path.basename(folder), root: folder, name: path.basename(folder) };
    const stateDir = values['state-dir'] ?? discovered?.stateDir;
    const coldPorts = createProjectGraphPorts(project, {
      readColdAgentLabels: () => readColdAgentLabels(stateDir, discovered?.id),
    });
    if (sub === 'digest') {
      const maxTokens = values['max-tokens'] ? Number.parseInt(values['max-tokens'], 10) : 350;
      if (!Number.isFinite(maxTokens) || maxTokens < 50 || maxTokens > 2000) {
        return fail(2, 'Choose --max-tokens between 50 and 2000.');
      }
      const res = await service.digest(project, maxTokens, coldPorts);
      if (values['hook-json']) {
        process.stdout.write(JSON.stringify(
          res.hasPriorWork
            ? {
                hookSpecificOutput: {
                  hookEventName: 'SessionStart',
                  additionalContext: res.digest,
                },
              }
            : {},
        ) + '\n');
      } else if (values.json) {
        process.stdout.write(JSON.stringify(res) + '\n');
      } else {
        process.stdout.write(res.digest + '\n');
      }
      return 0;
    }

    const limit = values.limit ? Number.parseInt(values.limit, 10) : undefined;
    const mode = values.mode as 'overview' | 'node' | 'support' | 'search' | undefined;
    if (mode !== undefined && !['overview', 'node', 'support', 'search'].includes(mode)) {
      return fail(2, 'Choose --mode overview, node, support or search.');
    }
    const result = await service.read(project, {
      ...(mode ? { mode } : {}),
      ...(values.node ? { nodeId: values.node } : {}),
      ...(values.claim ? { claimId: values.claim } : {}),
      ...(values.path ? { path: values.path } : {}),
      ...(values.query ? { query: values.query } : {}),
      ...(values.before ? { before: values.before } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      ...(values.cursor ? { cursor: values.cursor } : {}),
    }, coldPorts);
    if (values.json) {
      process.stdout.write(JSON.stringify(result) + '\n');
    } else {
      const topo = typeof result.topology === 'string' ? result.topology + '\n\n' : '';
      process.stdout.write(topo + JSON.stringify(result, null, 2) + '\n');
    }
    return 0;
  } finally {
    service.close();
  }
}
