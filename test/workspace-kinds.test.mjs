import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyManualWorkspace, isAgentAuthor, savedConversationViewCount, sortManualWorkspaces } from '../dist/workspace-kinds.js';

test('isAgentAuthor distinguishes Agent principals from browser and operator principals', () => {
  assert.equal(isAgentAuthor('agent:abc123'), true);
  assert.equal(isAgentAuthor('browser:local'), false);
  assert.equal(isAgentAuthor('browser:paired-1'), false);
  assert.equal(isAgentAuthor('operator'), false);
  assert.equal(isAgentAuthor(undefined), false);
});

test('classifyManualWorkspace separates human-only Personal workspaces from Agent-coauthored workspaces', () => {
  const snapshot = {
    agents: [
      { principal: 'agent:claude-1', label: 'claude-code', client: 'Claude Code' },
      { principal: 'agent:wb-1', label: 'workbuddy', client: 'WorkBuddy' },
    ],
    documents: [],
    resources: [],
    compositions: [
      { compositionId: 'conversation-c-1', version: 2, views: [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }] },
    ],
  };

  const personal = classifyManualWorkspace(
    {
      compositionId: 'workspace',
      version: 2,
      author: 'browser:local',
      receipts: [{ author: 'browser:local' }, { author: 'browser:local' }],
      views: [{ id: 'v1', component: 'rho.editor', version: '0.2.0', props: {}, bindings: {} }],
    },
    snapshot,
  );
  assert.equal(personal.ownership, 'personal');
  assert.equal(personal.collaborators.length, 0);
  assert.equal(personal.live, false);

  const coauthored = classifyManualWorkspace(
    {
      compositionId: 'workspace-2',
      version: 3,
      author: 'browser:local',
      receipts: [{ author: 'browser:local' }, { author: 'agent:claude-1' }, { author: 'browser:local' }],
      views: [{ id: 'v1', component: 'rho.editor', version: '0.2.0', props: {}, bindings: {} }],
    },
    snapshot,
  );
  assert.equal(coauthored.ownership, 'agent');
  assert.equal(coauthored.collaborators.length, 1);
  assert.equal(coauthored.collaborators[0].name, 'Claude Code');

  const agentCanvas = classifyManualWorkspace(
    {
      compositionId: 'agent-canvas',
      version: 1,
      author: 'browser:local',
      views: [],
    },
    snapshot,
  );
  assert.equal(agentCanvas.ownership, 'agent');
  assert.equal(agentCanvas.collaborators.length, 1);

  assert.equal(savedConversationViewCount(snapshot, 'conversation-c-1'), 3);
  assert.equal(savedConversationViewCount(snapshot, 'conversation-c-missing'), null);
  assert.equal(savedConversationViewCount(snapshot, 'workspace'), null);
});

test('sortManualWorkspaces bubbles live Agent workspaces ahead of idle numbered workspaces', () => {
  const ordered = sortManualWorkspaces([
    { kind: 'manual', ownership: 'personal', composition: { compositionId: 'workspace-2', version: 1, views: [] }, collaborators: [], live: false },
    { kind: 'manual', ownership: 'personal', composition: { compositionId: 'workspace', version: 1, views: [] }, collaborators: [], live: false },
    { kind: 'manual', ownership: 'agent', composition: { compositionId: 'workspace-3', version: 1, views: [] }, collaborators: [{ key: 'claude', name: 'Claude Code', markName: 'Claude Code', live: true }], live: true },
  ]);
  assert.deepEqual(ordered.map(x => x.composition.compositionId), ['workspace-3', 'workspace', 'workspace-2']);
});
