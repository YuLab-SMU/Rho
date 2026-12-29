import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RhoClient } from './client.js';
import { clientEntries, defaultStateDirectory, mcpCommand, mcpName } from './agent-connect.js';
import { warnIfStaleService } from './background.js';
import { running } from './running.js';
import { externalProjectSources, projectKindOf, type CompactProjectSource } from './project-paths.js';

// `rho connect` is the one command a setup prompt gives an Agent. The Agent names the project
// folder and itself; Rho finds the project in the service running for the state folder, grants
// it, and tells the Agent in its reply how to add the MCP server and check it. Everything the
// prompt used to spell out (paths, rules, ready entries) is in that reply, for the Agent to read.
export const connectUsage = `Connect yourself, an Agent, to a project of the Rho running on this machine:
  rho connect [PROJECT_FOLDER] --as NAME [--state-dir SERVICE_STATE] [--json]
PROJECT_FOLDER is the project's folder (the current folder without it). NAME is a short, stable
name for you, 1–128 characters from A–Z, a–z, 0–9, dot, underscore, colon, @ or hyphen; use the
same name when you run this again. Without --state-dir, Rho finds the running Rho that holds the
folder; give --state-dir and its state folder when more than one does.
The reply says how to add Rho's MCP server to your client; --json prints it as JSON.
`;

type Client = Pick<RhoClient, 'call'>;
export type GrantReply = Awaited<ReturnType<typeof grantReply>>;

export interface ProjectSummaryLike {
  id: string;
  root: string;
  name?: string;
  workspace?: boolean;
  sources?: Array<{ id: string; name: string; root: string }>;
}

// The same reply `rho --grant` prints: the grant, the stdio MCP server it serves and the ready
// entries for clients whose own mechanism has been used with Rho.
export async function grantReply(
  client: Client,
  project: ProjectSummaryLike,
  session: string,
  match?: { matchedVia?: 'root' | 'source'; matchedSource?: CompactProjectSource },
) {
  const granted = await client.call('session.grant', { projectId: project.id, externalSessionId: session });
  const command = mcpCommand(granted.connectionFile), name = mcpName(project.root);
  const sources = externalProjectSources(project);
  return {
    projectId: project.id,
    projectRoot: project.root,
    projectKind: projectKindOf(project),
    ...(sources.length ? { sources } : {}),
    ...(match?.matchedVia === 'source' ? { matchedVia: 'source' as const, ...(match.matchedSource ? { matchedSource: match.matchedSource } : {}) } : {}),
    session,
    connectionFile: granted.connectionFile,
    methods: granted.methods.length,
    mcp: { name, command: command[0]!, args: command.slice(1) },
    ...clientEntries(name, command, project.root),
  };
}

export function connectText(reply: GrantReply, root: string) {
  const pathNotes: string[] = [];
  if (reply.matchedVia === 'source' && reply.matchedSource) {
    pathNotes.push(`Note: the folder you named (${reply.matchedSource.root}) is attached to this project as source ${reply.matchedSource.alias} (${reply.matchedSource.name}); the project's working root is ${root}.`);
  }
  if (reply.projectKind === 'managed-workspace') {
    pathNotes.push(`Project path layout: working root is a Rho-managed workspace (${root}), not a user-chosen folder. Write generated scripts, results, figures and project-notes.md inside this working root unless the person asks to move or export them.`);
  } else {
    pathNotes.push(`Project path layout: working root is ${root}. Write generated scripts, results, figures and project-notes.md inside this folder using project-relative paths.`);
  }
  if (reply.sources?.length) {
    pathNotes.push(`Attached external source folders (read via their disk root in scripts/shell or via @<id>/<path> in Rho tools): ${reply.sources.map(s => `${s.alias} (${s.name}) -> ${s.root}`).join('; ')}.`);
  }
  pathNotes.push('Call project.paths (via rho_call) or run `rho paths --project .` anytime to inspect the working root, attached sources and configured remote compute places.');
  return [
    `Rho gave you access to the project ${JSON.stringify(path.basename(root))} (${root}) as ${reply.session}.`,
    ...pathNotes,
    '',
    '1. Add this MCP server to your own client, the way your client adds a local stdio MCP server. Keep the entry private, out of files under version control and, where your client allows it, for this project only. Leave your other settings, models and credentials as they are.',
    `   name: ${reply.mcp.name}`,
    `   command: ${reply.mcp.command}`,
    `   args: ${JSON.stringify(reply.mcp.args)}`,
    '   Ready entries for the clients Rho has been used with:',
    `   - Claude Code, run in the project folder: ${reply.claude}`,
    `   - Codex: ${reply.codex}`,
    `   - OpenCode: merge into ${reply.opencode.file}: ${JSON.stringify(reply.opencode.merge)}`,
    `   - DeepSeek Harness: append these lines to ${reply.dsh.file}, which it reloads by itself:`,
    '```yaml', reply.dsh.append.trimEnd(), '```',
    '   If your client cannot run a local stdio MCP server, tell the person so instead.',
    '2. Reload your MCP tools if your client can. If it loads MCP servers only when a session starts, stop here and tell the person to open a new session in the project folder.',
    `3. Call rho_index, with no arguments, through your client's own tools. In its reply, scopeHint.projectId must be ${reply.projectId} (scopeHint also reports projectRoot, rhoVersion/rhoBuildId/rhoOrigin, callerPrincipal, activeWorkspaceId and existing workspaces). Your MCP tools also include rho_graph_read for zero-round-trip orientation on the project's layered work graph, claim freshness and multi-session file lineage, rho_kernel_run for live Notebook cells, and canonical operation Skills via skills/list & skills/get (including rho.studio-layout for creating named workspaces under your own identity with composition.apply + meta.title, and annotation.update claim + annotation.reply for sticky notes).`,
    '4. Optional (untracked local SessionStart digest): to auto-inject a <=350-token <rho_work_state_digest> at session start without modifying git-tracked .claude/settings.json, you may add a SessionStart command hook running `rho graph digest --hook-json` in .claude/settings.local.json.',
    '',
    'You are connected only when rho_index answers through your own tools. Starting the MCP server yourself, for example over stdio, only tests the server; it does not connect your client, so do not report that as connected. Report what you configured and the rho_index result separately. If a step fails, report the error and run this command again with the same --as name.',
    '',
    'The file in args is your credential: do not print it or copy it into the project. Rho is already running: do not start another.',
  ].join('\n') + '\n';
}

const within = (folder: string, root: string) => folder === root || folder.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

export type Found = {
  client: RhoClient;
  state: string;
  project: ProjectSummaryLike;
  matchedVia: 'root' | 'source';
  matchedSource?: CompactProjectSource;
};
// The running Rho that holds a folder as a project: the state folder given, else each Rho that
// noted it is running and the default state. Each `rho connect`, `rho open` and `rho tool` asks this.
// When `includeSources` is true (used by connect/tool/capture), a folder inside an attached source
// folder resolves to its owning project when unambiguous and reports `matchedVia: 'source'`.
export async function findProject(
  folder: string,
  given: string | null,
  options: { includeSources?: boolean } = {},
): Promise<{ found: Found } | { found: null; code: number; message: string; running: { client: RhoClient; state: string }[] }> {
  // One Rho is one state folder, however its path is written: a home reached through a link
  // (/tmp is /private/tmp on macOS) names it twice.
  const real = async (place: string) => fs.realpath(place).catch(() => path.resolve(place));
  const listed = given ? [given] : [...(await running()).map(note => note.stateDirectory), defaultStateDirectory()];
  const states = [...new Map(await Promise.all(listed.map(async state => [await real(state), state] as const))).values()];
  const held: (Found & { depth: number })[] = [];
  const heldBySource: (Found & { depth: number })[] = [];
  const up: { client: RhoClient; state: string }[] = [];
  const stopped: string[] = [], other: string[] = [];
  for (const state of states) {
    let client: RhoClient;
    try { client = await RhoClient.fromFile(path.join(state, 'connection.json')); }
    catch { if (given) return { found: null, code: 1, message: `No Rho has run with the state folder ${state}.`, running: [] }; continue; }
    try {
      const projects = await client.call('project.list', {});
      up.push({ client, state });
      // The innermost project holding the folder, so a project inside another's folder is itself.
      const roots = await Promise.all(projects.map(async p => ({ project: p, root: await fs.realpath(p.root).catch(() => null) })));
      const found = roots.filter(r => r.root && within(folder, r.root)).sort((a, b) => b.root!.length - a.root!.length)[0];
      if (found) {
        held.push({ client, state, project: found.project, depth: found.root!.length, matchedVia: 'root' });
        continue;
      }
      if (options.includeSources) {
        const sourceMatches: Array<Found & { depth: number }> = [];
        for (const p of projects) {
          let bestForProject: { source: CompactProjectSource; depth: number } | null = null;
          for (const src of externalProjectSources(p)) {
            const srcRoot = await fs.realpath(src.root).catch(() => null);
            if (!srcRoot || !within(folder, srcRoot)) continue;
            if (!bestForProject || srcRoot.length > bestForProject.depth) {
              bestForProject = { source: { ...src, root: srcRoot }, depth: srcRoot.length };
            }
          }
          if (bestForProject) {
            sourceMatches.push({
              client,
              state,
              project: p,
              depth: bestForProject.depth,
              matchedVia: 'source',
              matchedSource: bestForProject.source,
            });
          }
        }
        if (sourceMatches.length) {
          heldBySource.push(...sourceMatches);
          continue;
        }
      }
      other.push(`${state} (${client.connection.url})`);
    } catch (error) {
      const e = error as { cause?: { code?: string }; error?: { message?: string }; message?: string };
      if (e?.cause?.code === 'ECONNREFUSED') { stopped.push(`${state} (last at ${client.connection.url})`); continue; }
      return { found: null, code: 1, message: e?.error?.message ?? e?.message ?? String(error), running: up };
    }
  }
  if (held.length > 1) return { found: null, code: 1, running: up, message: `More than one running Rho has ${folder} as a project: ${held.map(h => `${h.state} (${h.client.connection.url})`).join(', ')}. Ask the person which one they use, and run this again with --state-dir and its state folder.` };
  if (held[0]) return { found: held[0] };
  if (heldBySource.length > 1) {
    const distinctProjects = heldBySource.map(h => `${JSON.stringify(h.project.name ?? path.basename(h.project.root))} (${h.project.root})`);
    return {
      found: null,
      code: 1,
      running: up,
      message: `${folder} is attached as a source folder to multiple Rho projects: ${distinctProjects.join(', ')}. Pass the specific project's working root folder instead.`,
    };
  }
  if (heldBySource[0]) return { found: heldBySource[0] };
  if (other.length) return { found: null, code: 1, running: up, message: `${folder} is not a project of the Rho running for ${other.join(', ')}. Open it in Rho first: rho open "${folder}".` };
  return { found: null, code: 1, running: up, message: `Rho is not running${stopped.length ? ` for ${stopped.join(', ')}` : ' on this machine'}. Start it and open this folder with: rho open "${folder}".` };
}

export async function connectCli(args: string[]): Promise<number> {
  const fail = (code: number, message: string) => { process.stderr.write(message.trimEnd() + '\n'); return code; };
  let parsed;
  try { parsed = parseArgs({ args, options: { as: { type: 'string' }, 'state-dir': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } }, allowPositionals: true }); }
  catch (error) { return fail(2, (error instanceof Error ? error.message : String(error)) + '\n\n' + connectUsage); }
  const { values, positionals } = parsed;
  if (values.help) { process.stdout.write(connectUsage); return 0; }
  if (positionals.length > 1) return fail(2, 'Give one project folder; quote it if it has spaces.\n\n' + connectUsage);
  const session = values.as;
  if (!session || session === 'NAME') return fail(2, 'Add --as and a short, stable name for yourself, such as claude-code or hermes-agent, and use the same name when you run this again.');
  if (!/^[A-Za-z0-9._:@-]{1,128}$/.test(session)) return fail(2, 'A name after --as has 1–128 characters from A–Z, a–z, 0–9, dot, underscore, colon, @ or hyphen.');
  const asked = path.resolve(positionals[0] ?? process.cwd());
  const folder = await fs.realpath(asked).catch(() => null);
  if (!folder) return fail(1, `There is no folder ${asked}.`);
  const search = await findProject(folder, values['state-dir'] ? path.resolve(values['state-dir']) : null, { includeSources: true });
  if (!search.found) return fail(search.code, search.message);
  const chosen = search.found;
  await warnIfStaleService(chosen.state);
  try {
    const reply = await grantReply(chosen.client, chosen.project, session, {
      matchedVia: chosen.matchedVia,
      matchedSource: chosen.matchedSource,
    });
    process.stdout.write(values.json ? JSON.stringify(reply) + '\n' : connectText(reply, chosen.project.root));
    return 0;
  } catch (error) {
    const e = error as { error?: { message?: string }; message?: string };
    return fail(1, e?.error?.message ?? e?.message ?? String(error));
  }
}
