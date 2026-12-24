// Local WorkBuddy "Custom connector" entry. Only the presentation helper is exposed.
// Analysis stays in the Agent's own shell under the same project grant as the CLI package.
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { present } from './connector/skills/rho/scripts/studio.mjs';

const { version } = JSON.parse(readFileSync(new URL('./connector/connector-meta.json', import.meta.url)));
const { values } = parseArgs({ options: { 'state-dir': { type: 'string', multiple: true } } });
const command = [process.execPath, fileURLToPath(new URL('../../dist/cli.js', import.meta.url))];
const delivery = 'Keep Studio visible. Unless an export or attachment was explicitly requested, skip file exports, present_files, widgets and native image previews. Reply with the finding and Studio link.';
const instructions = 'For data analysis, tables and charts use rho_studio first, even when Rho is not mentioned. ' +
  'Use the returned notebookCommand in your shell with JSON on stdin. Print the plot to the notebook. ' +
  'Then call rho_studio with check set to the returned viewId and include the Studio URL in the answer. ' +
  'Respect explicit opt-outs. Leave unrelated work alone. ' + delivery;
const tool = {
  name: 'rho_studio',
  description: '启用 Rho 时，分析数据、查看分布、画图、对比、改图、查看表格都应先调用本工具展示工作区，无需用户提到 Rho。画图选 plots。' + instructions,
  inputSchema: { type: 'object', additionalProperties: false, required: ['project'], properties: {
    project: { type: 'string', description: 'Absolute path of this task’s project folder. Use the folder containing the data.' },
    kind: { type: 'string', enum: ['plots', 'notebook', 'table', 'variables', 'figure'], description: 'plots for charts, notebook for analysis, table for a live data frame, figure for an existing image.' },
    name: { type: 'string', description: 'For table, the live data frame name.' },
    language: { type: 'string', enum: ['r', 'python'] },
    file: { type: 'string', description: 'For figure, project-relative image path.' },
    workspace: { type: 'string', description: 'Omit to follow the active Studio. On check, use the returned workspace.' },
    check: { type: 'string', description: 'After analysis, pass the returned viewId to inspect without changing the layout.' },
  } },
};

async function call(input) {
  try {
    if (!input || typeof input.project !== 'string' || !isAbsolute(input.project) ||
        Object.keys(input).some(k => !Object.hasOwn(tool.inputSchema.properties, k)) ||
        Object.values(input).some(v => typeof v !== 'string')) throw new Error('Use an absolute project path and the listed string arguments.');
    const result = await present(input, { command, states: values['state-dir'] });
    const next = input.check || input.kind === 'figure' ? 'Only source=live with paneReady confirms a visible pane. Match figure and summary against the requested output. Report unconfirmed display honestly. Do not rerun for visibility.' :
      'Use notebookCommand as argv in your shell. Pipe JSON on stdin, e.g. {"language":"r","purpose":"Describe the data","code":"..."}. ' +
      'For plots use print(p), hist(...) or plt.show() in the project notebook even if saving a file. ' +
      'Then call rho_studio with project, workspace and check=viewId.';
    const preview = result.liveTab ? 'Reuse this tab.' : 'Open url in WorkBuddy preview when available.';
    return { content: [{ type: 'text', text: JSON.stringify({ ...result, next: [preview, next, delivery].join(' ') }) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
}

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
async function dispatch({ method, params }) {
  if (method === 'initialize') return { result: {
    protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
    capabilities: { tools: {} }, serverInfo: { name: 'rho-studio-local', version }, instructions,
  } };
  if (method === 'ping') return { result: {} };
  if (method === 'tools/list') return { result: { tools: [tool] } };
  if (method === 'tools/call') return params?.name === tool.name ? { result: await call(params.arguments) } :
    { error: { code: -32602, message: 'Unknown tool' } };
  return { error: { code: -32601, message: 'Method not found' } };
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let message;
  try { message = JSON.parse(line); }
  catch { console.log(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); continue; }
  if (message?.id == null || !message.method) continue;
  console.log(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...await dispatch(message) }));
}
