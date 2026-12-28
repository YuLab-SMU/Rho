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

test('contract text stays in the audit without obscuring shared implementation', () => {
  const block = Array.from({ length: 10 }, (_, i) => 'const a' + i + ' = sharedValue(' + i + ', otherValue);').join('\n');
  const sources = new Map([
    ['plugins/agent/src/contract.ts', block], ['src/presentation-contracts.ts', block],
    ['packages/contracts/src/helper.ts', block], ['web/helper.ts', block],
    ['web/i18n/en.ts', block], ['web/main.css', 'body {}'],
  ]);
  const { totals, implementation, linesByCategory } = snapshot(sources);
  assert.equal(totals.duplicatePairs, 10);
  assert.equal(totals.implementationPairs, 1);
  assert.deepEqual(implementation, [['packages/contracts/src/helper.ts', 1, 'web/helper.ts', 1, 10]]);
  assert.deepEqual(linesByCategory, { implementation: 20, contracts: 20, translations: 10, styles: 1 });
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

test('operation scopes include declared Pick keys and receiver reads in parameter defaults', () => {
  const stats = measure('src/graph/item.ts',
    "function read(this: Pick<Ports, 'openNotes' | 'read' | 'peer'>, notes = this.openNotes) { this['read'](notes); }");
  assert.equal(stats.picked, 3);
  assert.equal(stats.used, 2);
});

test('moving code to an extracted module or trading styles for implementation stays visible', () => {
  const paths = [
    'web/shell-state.ts', 'web/shell/workspace-windows.ts', 'web/shell/layout-edits.ts', 'web/use-graph-viewport.ts',
    'web/layout-save.tsx', 'web/mcp-editor.tsx', 'src/graph/project-watch.ts', 'src/conversation/send.ts',
    'src/browser-management.ts', 'plugins/tables/src/ui-controls.tsx', 'packages/process/src/group-signals.ts',
  ];
  const before = snapshot(new Map([['web/style.css', 'a {}\n'.repeat(paths.length)]]));
  const after = snapshot(new Map(paths.map(file => [file, 'export const value = 1;'])));
  assert.equal(before.totals.lines, after.totals.lines);
  assert.deepEqual(Object.keys(after.entries), paths);
  assert.ok(changes(before, after).includes('totals implementationLines 0 → ' + paths.length));
});
