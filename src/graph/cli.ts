import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { WorkLayersService } from './service.js';
import { foundationPaths } from '../foundation.js';
import { running } from '../running.js';
import { warnIfStaleService } from '../background.js';

async function warnIfStaleForFolder(folder: string): Promise<void> {
  const candidates = new Set<string>([
    ...(await running()).map(note => path.resolve(note.stateDirectory)),
    path.resolve(foundationPaths().state),
  ]);
  for (const stateDir of candidates) {
    const projects = await fs.readFile(path.join(stateDir, 'projects.json'), 'utf8')
      .then(text => JSON.parse(text) as Array<{ root?: unknown }>)
      .catch(() => null);
    if (!Array.isArray(projects)) continue;
    let matches = false;
    for (const item of projects) {
      if (typeof item?.root !== 'string') continue;
      const itemRoot = item.root;
      const root = await fs.realpath(itemRoot).catch(() => path.resolve(itemRoot));
      if (folder === root || folder.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) {
        matches = true;
        break;
      }
    }
    if (matches) {
      await warnIfStaleService(stateDir);
      return;
    }
  }
}

async function readColdAgentLabels(): Promise<Record<string, string>> {
  const file = path.join(foundationPaths().state, 'principals.json');
  try {
    const principals = JSON.parse(await fs.readFile(file, 'utf8')) as Array<{ id?: string; label?: string }>;
    const labels: Record<string, string> = {};
    for (const p of Array.isArray(principals) ? principals : []) {
      if (typeof p?.id === 'string' && typeof p?.label === 'string' && p.label) {
        labels[p.id] = p.label;
      }
    }
    return labels;
  } catch {
    return {};
  }
}

export const graphCliUsage = `Inspect a project's layered work graph or emit a bounded SessionStart digest without starting any runtime:
  rho graph digest [PROJECT_FOLDER] [--project FOLDER] [--max-tokens 350] [--json] [--hook-json]
  rho graph read [PROJECT_FOLDER] [--project FOLDER] [--mode overview|node|support|search] [--node ID] [--claim ID] [--path FILE] [--query TEXT] [--before ISO] [--limit 50] [--cursor TOKEN]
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
  if (!values['hook-json']) await warnIfStaleForFolder(folder).catch(() => {});

  const service = new WorkLayersService();
  const coldPorts = { readAgentLabels: readColdAgentLabels };
  try {
    const project = { id: 'cli:' + path.basename(folder), root: folder, name: path.basename(folder) };
    if (sub === 'digest') {
      const maxTokens = values['max-tokens'] ? Number.parseInt(values['max-tokens'], 10) : 350;
      if (!Number.isFinite(maxTokens) || maxTokens < 50 || maxTokens > 2000) {
        return fail(2, 'Choose --max-tokens between 50 and 2000.');
      }
      const res = await service.digest(project, maxTokens, coldPorts);
      if (values['hook-json']) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'SessionStart',
            additionalContext: res.digest,
          },
        }) + '\n');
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
