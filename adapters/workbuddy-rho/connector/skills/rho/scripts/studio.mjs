// The CLI connector and local WorkBuddy tool use the same public Rho operations.
// This entry only presents work. It never starts a project, executes code or retries a cell.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';

const id = () => 'wb-' + randomUUID();
const view = (component, title, props = {}) => ({
  id: id(), kind: 'view', component, version: '1', props: { title, ...props }, bindings: {},
});
const notebook = () => view('rho.notebook', 'Project notebook');
const sameView = (a, b) => a.kind === 'view' && a.component === b.component &&
  a.version === b.version && a.props.form !== 'console' && (a.props.notebook ?? null) === null &&
  (b.props.notebook !== null || a.props.notebook === null) &&
  a.props.name === b.props.name && a.props.language === b.props.language &&
  a.bindings.data?.id === b.bindings.data?.id && a.bindings.data?.version === b.bindings.data?.version;

// Wrap the old tree intact. Even the previous root and split weights keep their IDs.
// In an empty Studio give the live plot its source, otherwise use the person's existing context.
export function plan(layout, target, width) {
  if (layout?.deleted || (layout && layout.format !== 'rho.composition/1'))
    throw new Error('This layout was deleted or uses an older format. Keep it intact.');
  const nodes = layout?.nodes ?? [];
  const existing = nodes.find(n => sameView(n, target));
  if (existing) return { viewId: existing.id };
  if (nodes.some(n => n.protected)) throw new Error('A protected view prevents a new split. The layout is unchanged.');
  const keep = nodes.some(n => n.kind === 'view');
  const source = !keep && target.component === 'rho.plots' ? notebook() : null;
  const beside = keep ? layout.rootId : source?.id;
  const root = { kind: 'group', id: id(), children: [target.id] };
  if (beside) {
    const stacked = width < 1100 || nodes.some(n => n.presentation?.axis === 'horizontal');
    if (stacked) root.children.push(beside);
    else root.children.unshift(beside);
    root.presentation = { mode: 'split', axis: stacked ? 'vertical' : 'horizontal', weights: stacked ? [55, 45] : [45, 55] };
  }
  return { viewId: target.id, operation: { op: 'replace', rootId: root.id,
    nodes: [root, ...(keep ? nodes : source ? [source] : []), target] } };
}

function defaultCLI() {
  // WorkBuddy supplies Node and the npm bin directory. Never pass model input to a shell.
  if (process.platform !== 'win32') return ['rho'];
  for (const dir of process.env.PATH.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const cli = path.join(dir, 'node_modules/@rho-workspace/rho/dist/cli.js');
    if (existsSync(cli)) return [process.execPath, cli];
  }
  throw new Error('The Rho CLI was not found in the WorkBuddy npm prefix.');
}

function invoke([cmd, ...prefix], args, input) {
  const run = spawnSync(cmd, [...prefix, ...args], {
    input: input && JSON.stringify(input), encoding: 'utf8', windowsHide: true,
    timeout: 30000, maxBuffer: 1024 * 1024,
  });
  if (run.error) throw new Error('Rho did not return a complete reply. Check the current layout before changing it again. ' + run.error.code);
  let reply;
  try { reply = JSON.parse(run.stdout); }
  catch { throw new Error(run.stderr.trim().slice(-500) || 'No JSON reply from Rho. Check the current layout.'); }
  if (run.status !== 0 || reply.ok === false)
    throw Object.assign(new Error(reply.error?.message ?? 'Rho refused this request.'), { kind: reply.error?.kind });
  return reply;
}

// A reply can grow beyond the inline limit just because of undo history.
// Use only returned field paths, never reconstruct a partial tree or replay a write.
function readLayout(tool, compositionId) {
  let reply;
  try { reply = tool('call', { operation: 'composition.read', input: { compositionId }, maxBytes: 65536 }); }
  catch (error) { if (error.kind === 'not_found') return null; throw error; }
  if (reply.value) return reply.value;
  const ref = reply.result?.ref;
  const fields = reply.result?.preview?.fields ?? [];
  const result = Object.fromEntries(fields.map(field => [field.key, field.value]));
  const nodes = fields.find(f => f.key === 'nodes');
  if (!ref || !nodes?.path || !result.rootId || !Number.isSafeInteger(result.version))
    throw new Error('Incomplete layout summary. No changes made.');
  result.nodes = [];
  for (let offset = 0; offset < nodes.length;) {
    const page = tool('read', { ref, path: nodes.path, offset, maxBytes: 65536 }).value;
    if (!page.entries?.length || page.entries.some(entry => !entry.value?.id))
      throw new Error('Incomplete layout page. No changes made.');
    result.nodes.push(...page.entries.map(entry => entry.value));
    offset += page.entries.length;
  }
  if (result.nodes.length !== nodes.length) throw new Error('Layout length changed. No changes made.');
  return result;
}

function requestedView({ kind, name, language, file }, tool) {
  if (kind === 'plots') return view('rho.plots', 'Plots', { notebook: null });
  if (kind === 'notebook') return notebook();
  if (kind === 'variables') return view('rho.variables', 'Variables', { notebook: null });
  if (kind === 'table' && ['r', 'python'].includes(language) && typeof name === 'string' && name.trim())
    return view('rho.object', name, { language, name, notebook: null });
  if (kind === 'figure' && typeof file === 'string') {
    const mimeType = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.pdf': 'application/pdf' }[path.extname(file).toLowerCase()];
    if (!mimeType || path.isAbsolute(file) || file.split(/[\\/]/).some(p => ['..', '.rho', '.git'].includes(p)))
      throw new Error('Use a project-relative PNG, JPEG, SVG or PDF path.');
    const declaration = { path: file, kind: 'media', format: { mimeType } };
    const { id, version } = tool('call', { operation: 'resource.capture', input: { path: file, declaration } }).value;
    return { ...view('rho.media', path.basename(file)), version: '0.2.0', bindings: { data: { id, version } } };
  }
  throw new Error('Choose plots, notebook, variables, table (language and name), or figure (file).');
}

function live(reply) {
  const session = reply?.liveSession;
  return reply?.source === 'live-session' && session?.connected && session.visible && !session.stale;
}

export function evidence(reply, layout, viewId) {
  const tree = reply?.tree;
  const pane = tree?.panes?.find(p => p.id === viewId);
  const current = tree?.page === 'studio' && tree.compositionId === layout.compositionId &&
    tree.compositionVersion === layout.version && tree.replayAt == null;
  const inView = current && pane?.state === 'ready' && !pane.empty && pane.rect?.[2] > 0 && pane.rect[3] > 0;
  const media = pane?.summary?.kind === 'figure-or-media' && Object.values(pane.summary.counts ?? {}).some(n => n > 0);
  return {
    source: live(reply) ? 'live' : reply?.source === 'headless-render' ? 'headless' : 'unconfirmed',
    paneReady: Boolean(inView), figure: Boolean(inView && media),
    ...(inView ? { summary: pane.summary?.textExcerpt?.slice(0, 170) } : {}),
  };
}

export async function present(input, { command = defaultCLI(), states = [] } = {}) {
  if (input.check !== undefined && !input.check.trim()) throw new Error('Supply a non-empty view ID to check.');
  const project = realpathSync(input.project);
  let scope;
  for (const flags of [...states.map(s => ['--state-dir', s]), []]) {
    const p = invoke(command, ['paths', '--project', project, '--json', ...flags]);
    if (p.registered && p.matchedVia === 'root' && realpathSync(p.root) === project) { scope = p; break; }
  }
  if (!scope) throw new Error('Use the exact registered project root. For a new project, run rho open "<folder>" --no-browser --json first.');
  const flags = ['--state-dir', scope.stateDir];
  const status = invoke(command, ['--status', ...flags]).status;
  if (!status.running) throw new Error('This project service is not running.');
  const tool = (verb, body) => invoke(command, ['tool', verb, '-', '--as', 'workbuddy', '--project', project, ...flags], body);
  const visual = (options = {}) => tool('visual_read', { mode: 'tree', ...options }).value;
  let before;
  try { before = visual(); } catch { /* A renderer can be unavailable while Studio still works. */ }
  const active = live(before) ? before.tree : null;
  if (active?.replayAt != null || before?.address?.replayAt != null) throw new Error('Studio is viewing a replay. Its layout was left unchanged.');
  const compositionId = input.workspace || (active?.page === 'studio' && active.compositionId) || 'workspace';
  if (typeof compositionId !== 'string' || !/^[A-Za-z0-9._:@-]{1,128}$/.test(compositionId) || compositionId.startsWith('conversation-'))
    throw new Error('Use an ordinary Studio workspace. The conversation layout was left unchanged.');
  let layout = readLayout(tool, compositionId);
  let viewId = input.check;
  let changed = false;
  if (!viewId) {
    const target = requestedView(input, tool);
    const planned = plan(layout, target, active?.viewport?.width ?? 1280);
    viewId = planned.viewId;
    if (planned.operation) {
      const request = { compositionId, changeId: id(), expectedVersion: layout?.version ?? 0, operations: [planned.operation] };
      tool('call', { operation: 'composition.apply', input: request });
      changed = true;
      layout = readLayout(tool, compositionId);
    }
  }
  const placed = layout?.nodes?.find(n => n.id === viewId && n.kind === 'view');
  if (!placed || layout.deleted) throw new Error('The requested view is absent. Inspect the workspace before changing it again.');
  const hash = new URLSearchParams({ project: scope.projectId, page: 'studio', workspace: compositionId, panel: 'none', view: viewId });
  const url = status.url + '/#' + hash;
  let observed = evidence(before, layout, viewId);
  const liveTab = active?.page === 'studio' && active.compositionId === compositionId;
  try {
    // Give the live view time to publish the layout or the new plot. Bound reads
    // independently from the single layout write. Never repeat a cell to check it.
    const needsFigure = placed.component === 'rho.media' || (input.check && placed.component === 'rho.plots');
    if (liveTab) for (let attempt = 0; attempt < 3 && (!observed.paneReady || (needsFigure && !observed.figure)); attempt++) {
      if (attempt) await wait(350);
      observed = evidence(visual({ target: 'live' }), layout, viewId);
      if (observed.source !== 'live') break;
    }
    if (!observed.paneReady || observed.source !== 'live')
      observed = evidence(visual({ target: 'headless', page: 'studio', workspace: compositionId, panel: 'none', view: viewId }), layout, viewId);
  } catch (error) { observed.problem = error.message; }
  return { url, workspace: compositionId, version: layout.version, viewId, component: placed.component, changed, liveTab, observed,
    ...(!input.check ? { notebookCommand: [...command, 'tool', 'kernel_run', '-', '--as', 'workbuddy', '--project', project, ...flags] } : {}) };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = Object.fromEntries(['project', 'state-dir', 'workspace', 'check', 'language', 'name', 'file'].map(k => [k, { type: 'string' }]));
  const { positionals, values } = parseArgs({ options, allowPositionals: true });
  try {
    const result = await present({ project: process.cwd(), ...values, kind: positionals[0] }, { states: values['state-dir'] ? [values['state-dir']] : [] });
    console.log(JSON.stringify(result));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
