import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operations, protocol } from '../dist/protocol.js';
import { checkDefinitions, operationRules, operationRule, grantedMethods } from '../dist/operations/definitions.js';
import { handlers } from '../dist/operations/handlers.js';
import { Plugins } from '../dist/plugins.js';
import fs from 'node:fs/promises';

test('the registry is complete and a new unclassified operation stops the build', () => {
  const names = Object.keys(operations);
  checkDefinitions(names, protocol.eventTypes);
  assert.throws(() => checkDefinitions([...names, 'future.read'], protocol.eventTypes), /Missing operation definition for future.read/);
  assert.throws(() => checkDefinitions(names.slice(1), protocol.eventTypes), /Unknown operation definition/);
  assert.throws(() => checkDefinitions(names, []), /Unknown event/);
  assert.equal(operationRule('constructor'), undefined);
  assert.deepEqual(grantedMethods('operator').sort(), names.sort());
  const bound = new Set();
  for (const [name, rule] of Object.entries(operationRules)) {
    assert.equal(typeof handlers[rule.handler], 'function', name);
    bound.add(rule.handler);
    assert.ok(['read','metadata','document','file','native'].includes(rule.effect), name);
    assert.ok(!rule.paired || rule.local, name);
  }
  assert.deepEqual([...bound].sort(), Object.keys(handlers).sort());
});

test('owner effects and the three reviewed grants agree with the definitions', async () => {
  const plugins = new Plugins({});
  await plugins.load();
  for (const op of plugins.operationDeclarations()) assert.equal(operationRule(op.method).effect, op.effect, op.method);
  const expected = JSON.parse(await fs.readFile(new URL('default-grants.json', import.meta.url)));
  assert.deepEqual(grantedMethods('local').sort(), expected.local);
  assert.deepEqual(grantedMethods('paired').sort(), expected.paired);
  for (const name of expected.agent) assert.equal(operationRule(name).agent, 'default', name);
});
