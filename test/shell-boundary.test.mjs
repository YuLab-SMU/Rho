import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The shell renders Screen and owner records; it does not decide attention.
// It may reach the rules only through the live adapter.
const shell = fileURLToPath(new URL('../web/shell/', import.meta.url));
const allowed = new Set(['browser', 'expression', 'live-workspace', 'shell-layout', 'studio-agents', 'ui-contract', 'plugin-presentation', 'execution-facts', 'extension-view']);
const files = fs.readdirSync(shell, { recursive: true }).map(String).filter(f => /\.(ts|tsx)$/.test(f));

test('the shell imports only the allowed rule and contract modules', () => {
  assert.ok(files.length > 0);
  const found = files.flatMap(file => [...fs.readFileSync(path.join(shell, file), 'utf8').matchAll(/from '((?:\.\.\/)+)src\/([a-z-]+)\.js'/g)].map(m => [file, m[2]]));
  assert.deepEqual(found.filter(([, name]) => !allowed.has(name)), []);
});

test('expression and studio-agents are used for their types only', () => {
  const values = files.filter(file => /^import \{[^}]*\} from '(?:\.\.\/)+src\/(?:expression|studio-agents)\.js'/m.test(fs.readFileSync(path.join(shell, file), 'utf8')));
  assert.deepEqual(values, [], 'import type from expression.js / studio-agents.js');
});
