import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changes, duplicates, measure, production, snapshot } from '../scripts/ci/engineering.mjs';

test('production scope keeps runner code and styles separate from tests and generated contracts', () => {
  const paths = ['plugins/kernel/runners/run.py', 'src/service.ts', 'web/page.css', 'packages/contracts/src/index.ts',
    'src/contracts/contract.generated.ts', 'test/demo.test.mjs', 'desktop/test/ui.cjs', 'plugins/kernel/dist/index.js'];
  assert.deepEqual(paths.filter(production), paths.slice(0, 4));
  assert.deepEqual(measure('web/page.css', 'a {}\n'), { lines: 1 });
});

test('the report distinguishes declared ports, actual operation use and component inputs', () => {
  const sample = [
    'class Host { operationPorts() { return { get cells() {}, set cells(value) {}, run() {}, end() {} }; } }',
    'function act(this: Ports) { this.run(this.cells); this.run(this.cells); }',
    'function Screen() {',
    '  const active = React.useState(true); useEffect(refresh); useLayoutEffect(scroll);',
    '  return <Pane active={active} onClose={close} />;',
    '}',
  ];
  assert.deepEqual(measure('web/page.tsx', sample.join('\n')), {
    lines: 6, longest: 4, ports: 3, used: 2, props: 2, states: 1, effects: 2,
  });
});

test('overlapping duplicate windows yield a single pair with both locations', () => {
  const block = Array.from({ length: 12 }, (_, i) => 'const result' + i + ' = await request(' + i + ');').join('\n');
  assert.deepEqual(duplicates(new Map([['a', 'start\n' + block], ['b', block.replaceAll('const', '  const')]])),
    [['a', 2, 'b', 1, 12]]);
});

test('smaller entry points cannot hide an oversized new helper and an added hook', () => {
  const before = snapshot(new Map([['web/main.tsx', 'function App(){\n  return 1;\n}']]));
  const after = snapshot(new Map([['web/main.tsx', 'function App(){ useState(0); }'],
    ['web/detail.ts', 'function detail(){\n' + '  draw();\n'.repeat(800) + '}']]));
  const warnings = changes(before, after);
  assert.ok(warnings.includes('web/main.tsx states 0 → 1'));
  assert.ok(warnings.includes('web/detail.ts entered the report'));
  assert.ok(warnings.includes('totals longFunctions 0 → 1'));
  assert.deepEqual(changes(before, before), []);
});
