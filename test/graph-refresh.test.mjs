import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

// Drive the real projection hook and timeline with delayed replies. Measure
// graph identity, so the test is independent of CPU speed and React renders.
test('live clocks, slow polls and metadata changes leave history intact while cursor updates drain', async t => {
  let launched;
  try { launched = await launchCaptureBrowser(); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => launched.browser.close());
  const page = await launched.browser.newPage();
  const bundle = await build({
    bundle: true, write: false, platform: 'browser', jsx: 'automatic',
    external: ['node:*', 'virtual:*'], loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { useGraphData } from './web/use-graph-data.ts';
      import { Timeline } from './web/timeline.tsx';
      import { GraphSwimlane } from './web/graph-swimlane.tsx';
      let snapshot = { cursor: 1, project: { id: 'p', root: '/p' }, compositions: [], documents: [], conversations: [],
        resources: [], catalog: { plugins: [], operations: [{ method: 'project.graph.read', authorized: true, state: 'available' }] } };
      window.pending = [];
      const client = { call: (method, params) => new Promise(resolve => pending.push({ params, resolve })) };
      const root = createRoot(document.body.appendChild(document.createElement('div')));
      const files = { files: [] };
      function View() {
        const data = useGraphData(client, snapshot, files, { running: true }, '');
        window.data = data;
        return <>
          <Timeline graph={data.process} marks={data.marks} running cursor={null} playing={false} speed={1} />
          <GraphSwimlane layers={data.layers} sceneSignals={null} onRevealNode={() => {}} />
        </>;
      }
      window.render = update => { snapshot = { ...snapshot, ...update }; root.render(<View />); };
      render({});
    ` },
  });
  const wait = fn => page.waitForFunction(fn, undefined, { polling: 20, timeout: 5000 });
  const start = new Date('2027-01-01T00:00:00Z');
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(+start + 10_000));
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await wait(() => window.pending.length === 1);
  await page.clock.runFor(1350);
  await page.evaluate(() => {
    window.first = {
      revision: 'r1', files: [{ path: 'a.js', bytes: 10, category: 'code' }], cells: [], claims: [],
      notesText: '', scriptAst: {}, coordinationEvents: [], turnOrder: ['a'],
      turns: [{ conversationId: 's', conversationTitle: 'one', agent: 'Mock',
        turn: { id: 'a', state: 'running', text: 'check', sentAt: new Date().toISOString(),
          steps: [{ kind: 'tool', id: 'w', tool: 'Write', detail: '/p/a.js', at: new Date().toISOString(), outcome: 'returned' }] } }],
    };
    pending.shift().resolve(first);
  });
  await wait(() => window.data?.serverProj.revision === 'r1');
  const summary = page.locator('.graph-timeline-text > span');
  const before = await summary.innerText();
  await page.evaluate(() => { window.original = data; });
  await page.clock.runFor(350);
  assert.equal(await page.evaluate(() => pending.length), 0, 'a missed tick does not queue a retry');
  await page.clock.runFor(3600);
  await wait(() => pending.length === 1);
  assert.notEqual(await summary.innerText(), before, 'the live duration still advances');
  const writes = page.locator('button[data-coord-kind="write"]');
  assert.equal(await writes.count(), 1);
  await writes.evaluate(el => el.click());
  await wait(() => document.querySelector('[data-coord-kind="write"][aria-pressed="true"]'));
  await page.evaluate(() => {
    render({ project: { id: 'p', root: '/p' } });
    pending.shift().resolve({ ...structuredClone(first), turns: [], revision: 'r2' });
  });
  await wait(() => data.serverProj.revision === 'r2');
  assert.ok(await page.evaluate(() => original.process === data.process && original.layers === data.layers));
  assert.equal(await writes.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await wait(() => document.querySelector('[data-coord-kind="write"][aria-pressed="false"]'));
  await page.evaluate(() => render({ cursor: 2 }));
  await wait(() => pending.length === 1);
  await page.evaluate(() => { window.prior = data; render({ cursor: 3 }); });
  await wait(() => data !== prior);
  await page.evaluate(() => pending.shift().resolve({ ...structuredClone(first), turns: [], files: [], revision: 'r3' }));
  await wait(() => data.serverProj.revision === 'r3');
  assert.ok(await page.evaluate(() => original.process !== data.process && original.turns === data.turns));
  await page.clock.runFor(350);
  await wait(() => pending.length === 1);
  assert.deepEqual(await page.evaluate(() => pending[0].params.knownTurns), ['a']);
  await page.evaluate(() => {
    const second = structuredClone(first.turns[0]);
    second.turn.id = 'b';
    second.turn.steps[0].id = 'w2';
    second.turn.steps[0].detail = '/p/b.js';
    pending.shift().resolve({ ...first, turnOrder: ['a', 'b'], turns: [second], revision: 'r4' });
  });
  await wait(() => data.serverProj.revision === 'r4');
  assert.deepEqual(await page.evaluate(() => data.turns.map(t => t.turn.id)), ['a', 'b']);
  assert.equal(await writes.count(), 2);
  await page.evaluate(() => render({ project: { id: 'q', root: '/q' } }));
  await wait(() => pending.length === 1);
  assert.deepEqual(await page.evaluate(() => [data.turns.length, pending[0].params.knownTurns]), [0, []]);
  assert.equal(await writes.count(), 0);
  await page.evaluate(() => pending.shift().resolve(first));
  await wait(() => data.turns.length === 1);
  await page.evaluate(() => render({ principal: 'another-reader' }));
  await wait(() => pending.length === 1);
  assert.deepEqual(await page.evaluate(() => [data.turns.length, pending[0].params.knownTurns]), [0, []]);
});
