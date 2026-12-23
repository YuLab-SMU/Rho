export const reply = `import { setTimeout as sleep } from 'node:timers/promises';
for await (const _ of process.stdin) {}
const args = process.argv, resume = args.includes('--resume');
const session_id = args[args.indexOf(resume ? '--resume' : '--session-id') + 1];
const out = record => console.log(JSON.stringify({ session_id, ...record }));
out({ type: 'system', subtype: 'init', model: 'scripted' });
for (let i = 0; i < (resume ? 40 : 1); i++) {
  if (resume) await sleep(300);
  const text = resume ? ('Part ' + i + ' ').padEnd(44, 'x') + '.' : 'Earlier result';
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
}
out({ type: 'result', subtype: 'success', is_error: false });`;
