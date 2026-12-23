import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { digest, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { WorkLayersService, type ProjectGraphProjection } from '../graph/service.js';
import { createProjectGraphPorts } from '../graph/ports.js';
import { readKernelHistory } from '@rho-workspace/plugin-kernel';
import type { Plugins } from '../plugins.js';

const output = parentPort!;
const graph = new WorkLayersService({ onFilesChanged: changed => output.postMessage({ changed }) });
let tables: Plugins | undefined;

async function table({ project, task, input: b, resources }: any) {
  if (!tables) {
    const { Plugins } = await import('../plugins.js');
    tables = await new Plugins({ plugins: ['files', 'tables', 'charts'], resources }).load();
  }
  tables.sourceFolders.set(project.id, project.sources ?? []);
  const owner = tables.project(project.root, project.id), files = owner.need('files');
  if (task === 'declaration') {
    const { data } = await files.bytes(b.resource);
    return tables.need('tables').lexicalCsvDeclaration(data, b.relative, b.maximum);
  }
  const service = owner.need('tables');
  const read = async () => {
    if (task === 'page') return service.page(b.resource, b.offset, b.limit, b.sort, b.filter);
    if (task === 'plot') return owner.need('charts').plot(b.resource, b.x, b.y, b.maxPoints, b.keyColumn);
    const data = await service.rows(b.resource);
    requireThat(data.entityKey, 'condition', 'Selection requires an explicit unique key and namespace.');
    const wanted = new Set(b.entities);
    for (const row of data.rows) wanted.delete(row[data.entityKey]);
    requireThat(!wanted.size, 'stale', 'One or more selected entities are absent from this resource version.');
    return { namespace: data.namespace };
  };
  const result = await read();
  // The request names a specific version. Never silently switch to newer bytes.
  await files.resolve(b.resource);
  return result;
}

function projectView(projection: ProjectGraphProjection, b: any) {
  if (!b) return projection;
  const { revision, claims, observationIssues, filesTruncated, truncatedDirs } = projection;
  if (b.knownRevision === revision) return { revision, unchanged: true };
  if (b.claimsOnly) return { revision, claimsOnly: true, claims, observationIssues, filesTruncated, truncatedDirs };
  if (!b.knownTurns) return projection;
  const known = new Set(b.knownTurns);
  const turnOrder = projection.turns.map(turn => digest(JSON.stringify(turn)));
  return { ...projection, turnOrder, turns: projection.turns.filter((_, i) => !known.has(turnOrder[i])) };
}

async function compute(job: any) {
  if (job.op === 'table') return table(job);
  const { project, live, input, epoch, start } = job;
  const ports = createProjectGraphPorts(project);
  ports.currentEpoch = () => Atomics.load(epoch, 0) === start;
  ports.ownsProject = () => {
    if (!live.lease || !ports.currentEpoch!()) return false;
    try { return JSON.parse(readFileSync(path.join(project.root, '.rho', 'service.lock'), 'utf8')).nonce === live.lease; }
    catch { return false; }
  };
  ports.observeOnly = live.observeOnly;
  ports.commandLimits = live.commandLimits;
  ports.execution = live.execution;
  if (live.agentEnabled === false) ports.readExternalHarness = async () => [];
  if (live.labels) ports.readAgentLabels = async () => live.labels;
  if (live.person) ports.readPersonPerspective = () => live.person;
  if (live.terminal) ports.readTerminalCommands = async () => live.terminal;
  if (live.consoleCommands) ports.readConsoleCommands = async () => live.consoleCommands;
  if (live.turns?.length) ports.liveTurns = () => live.turns;
  if (live.kernel?.length) ports.readKernelCells = async () => {
    const cells = new Map((await readKernelHistory(project.root)).cells.map(cell => [cell.cellId, cell]));
    for (const cell of live.kernel) cells.set(cell.cellId, cell);
    return [...cells.values()];
  };
  if (job.op === 'read') return graph.read(project, input, ports);
  if (job.op === 'projection') return projectView(await graph.projection(project, ports), input);
  if (job.op === 'digest') return graph.digest(project, input.maxTokens, ports, input.refs);
  const { hot } = await graph.syncProject(project, ports);
  return { hot: { perspective: hot.perspective } };
}

// Control messages are ordered with reads so that close never invalidates a
// SQLite handle during use. Epoch changes are visible immediately.
let tail = Promise.resolve();
output.on('message', job => {
  tail = tail.then(async () => {
    if (job.close) {
      graph.close();
      output.close();
      return;
    }
    if (job.invalidate) {
      if (job.remove) { graph.closeProject(job.invalidate); tables?.sourceFolders.delete(job.invalidate); }
      else graph.invalidate(job.invalidate);
      return;
    }
    try { output.postMessage({ value: await compute(job) }); }
    catch (e) {
      const error = e instanceof Fault ? e : new Fault('storage', 'Project inputs could not be read. Check the original files before retrying.');
      output.postMessage({ error: { kind: error.kind, message: error.message, details: error.details } });
    }
  });
});
