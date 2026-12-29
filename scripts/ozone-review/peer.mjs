// Local ACP fixture for the browser exercise. The file reads are real. Usage,
// timing and the request to replace numbers are scripted. No model or file writes.
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const sessionId = 'demo-' + process.pid;
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const update = update => send({ method: 'session/update', params: { sessionId, update } });
let pending;
createInterface({ input: process.stdin }).on('line', async line => {
  const { method, id, params, result } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } });
  if (method === 'session/new') return reply({ sessionId });
  if (method === 'session/close' || method === 'session/delete') return reply({});
  if (id === 'review' && !method && pending !== undefined) {
    const text = result?.outcome?.optionId === 'keep' ? 'Original wording kept.' : 'Demo only. No edit performed.';
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    update({ sessionUpdate: 'usage_update', used: 810000, size: 0 });
    send({ id: pending, result: { stopReason: 'end_turn' } });
    pending = undefined;
    return;
  }
  if (method !== 'session/prompt') return;
  if (params.prompt[0].text.startsWith('Check the chart')) {
    const path = 'results/counts.png';
    fs.accessSync(path);
    update({ sessionUpdate: 'tool_call', toolCallId: 'img', title: 'Check chart caption', kind: 'read',
      status: 'in_progress', locations: [{ path }] });
    return; // Deliberately left running until the test service closes.
  }
  update({ sessionUpdate: 'usage_update', used: 810000, size: 1000000 });
  for (const [toolCallId, path] of [['missing', 'results/may.csv'], ['found', 'results/monthly_ozone.csv']]) {
    update({ sessionUpdate: 'tool_call', toolCallId, title: 'Read ' + path, kind: 'read',
      status: 'pending', locations: [{ path }], rawInput: { file_path: path } });
    await delay(350);
    let status = 'completed';
    try { fs.readFileSync(path, 'utf8'); } catch { status = 'failed'; }
    update({ sessionUpdate: 'tool_call_update', toolCallId, status });
  }
  pending = id;
  send({ id: 'review', method: 'session/request_permission', params: {
    sessionId, toolCall: { toolCallId: 'write', title: 'Replace only the numbers?', rawInput: { file_path: 'project-notes.md' } },
    options: [{ optionId: 'numbers', kind: 'allow_once', name: 'Replace numbers' },
      { optionId: 'keep', kind: 'reject_once', name: 'Keep original' }],
  } });
});
