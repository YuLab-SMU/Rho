import { checkDefinitions } from './operations/definitions.js';
import { snapshotParts } from './observation-parts.js';
import { agentAccess } from './agent-access.js';
import { extensionOperations, extensionResponses, extensionDescriptions } from './extension-contract.js';
import { layoutTemplateOperations, layoutTemplateResponses, layoutTemplateDescriptions } from './layout-template-contract.js';
import { evidenceSchema } from './evidence-capture.js';
import { ownerContracts } from './contracts/owners.generated.js';
import { enhancementSchemas } from './enhancement-contracts.js';
import { discoverySchemas } from './discovery-contracts.js';
import { presentationSchemas } from './presentation-contracts.js';
import * as contract from './response-contracts.js';
import { objectSchema as obj, text, refSchema as ref } from '@rho-workspace/plugin-contracts';
import { routeSchemas } from './task-routing-contract.js';
import { baseProtocol } from './protocol-base.js';
import { projectWorkSchema } from './work-contract.js';
import { uiLocationSchema, uiContextSchema } from './ui-context.js';
const base = structuredClone(baseProtocol);

// ---------------------------------------------------------------------------
// Owner-declared operations.
//
// Each functional component owns the schema of every operation it declares. Rho
// keeps no second copy: the snapshot in contracts/owners.generated.ts is derived
// from the owner package's pure contract entry (source identity and entry digest
// recorded there), and this file adds only what the application actually owns —
// the project every request is scoped to.
// ---------------------------------------------------------------------------
type JsonSchema = { [key: string]: unknown };
interface OwnerOperationContract { inputSchema: JsonSchema; outputSchema: JsonSchema; requires: string[]; effect: string }
const ownerSchema = (id: string, name: string): JsonSchema => ownerContracts.selected[id][name] as JsonSchema;
const ownerSchemaRecord = (id: string, name: string): Record<string, JsonSchema> => ownerContracts.selected[id][name] as Record<string, JsonSchema>;

const project = { projectId: base.operations['capability.list'].properties.projectId };
const op = { ...project, operationId: base.operations['action.lookup'].properties.operationId };
const positive = { type: 'integer', minimum: 1 };
const integer = { type: 'integer', minimum: 0 };
const record = { type: 'object' };
const array = (items: any) => ({ type: 'array', items });
const response = (properties: Record<string, any>, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: true });
const changeId = { type: 'string', pattern: '^[A-Za-z0-9._:@-]{1,128}$' };
const identity = changeId;
// Claude Code and Codex through their adapters, and any other ACP v1 Agent without a per-agent
// adapter: 'acp' is the command named when the service started (--acp-command), 'acp:' and a name
// an Agent the person added in Rho (conversation.agents.add).
const agentBackend = { type: 'string', pattern: '^(claude-acp|codex-acp|acp|acp:[a-z0-9][a-z0-9-]{0,39})$' };
const outsideAgent = { enum: ['claude-code', 'codex'] };
const addedTo = response({ agent: outsideAgent, name: text, scope: { enum: ['folder', 'user'] }, at: text });
const choiceText = { type: 'string', minLength: 1, maxLength: 512 }, choiceValue = { anyOf: [choiceText, { type: 'boolean' }] };
const choices = { type: 'object', maxProperties: 12, propertyNames: { maxLength: 512 }, additionalProperties: choiceValue };
const digest = ref.properties.version;

// The application's scope is the one field every owner operation gains here. Owner
// inputs keep their own additionalProperties/required meaning; only the project
// identity and its requirement are added, exactly as a caller supplies them.
function scoped(input: JsonSchema): JsonSchema {
  const properties = (input.properties ?? {}) as Record<string, JsonSchema>;
  const required = (input.required as string[] | undefined) ?? Object.keys(properties);
  return { ...input, properties: { ...project, ...properties }, required: ['projectId', ...required.filter(name => name !== 'projectId')] };
}

const ownerOperations: Record<string, OwnerOperationContract> = {};
for (const owner of ['documents', 'files', 'r', 'requirements', 'tables', 'media', 'charts', 'agent', 'console', 'kernel', 'figures', 'skills']) {
  for (const [method, contract] of Object.entries(ownerSchemaRecord(owner, 'operationContracts') as unknown as Record<string, OwnerOperationContract>)) {
    ownerOperations[method] = contract;
  }
}

export const operations: Record<string, any> = { ...base.operations, ...extensionOperations, ...layoutTemplateOperations,
  'observation.snapshot': obj({ ...project, parts: { type: 'array', items: { enum: snapshotParts }, maxItems: snapshotParts.length, uniqueItems: true }, after: integer, knownCatalogDigest: digest, activityAfter: integer, includeHost: { type: 'boolean' } }, ['projectId']),
  'protocol.describe': obj({ ...project, method: text, cursor: { type: ['string', 'null'], maxLength: 128 }, limit: { type: 'integer', minimum: 1, maximum: 100 }, maxBytes: { type: 'integer', minimum: 1024, maximum: 65536 } }, []),
  'project.pick': obj({}),
  'project.source.pick': obj({ purpose: { enum: ['project', 'source'] } }, []),
  'project.source.add': obj(project),
  'project.remove': obj({ ...project, stop: { type: 'boolean' } }, ['projectId']),
  'project.reveal': obj(project),
  'project.restore': obj(project),
  'project.createWorkspace': obj({ name: { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' }, selectionIds: { type: 'array', items: text, minItems: 1, maxItems: 32, uniqueItems: true }, changeId: text }),
  'project.create': obj({
    name: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[^/\\\\]+$', not: { enum: ['.', '..', '.rho', '.git'] } },
    parentSelectionId: text,
    useSelectedFolder: { type: 'boolean' },
    folderName: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[^/\\\\]+$', not: { enum: ['.', '..', '.rho', '.git'] } },
    sourceSelectionIds: { type: 'array', items: text, minItems: 1, maxItems: 32, uniqueItems: true },
    changeId: text,
  }, ['name']),
  // The person's own view of their selected folders: bounded one-level entries,
  // canonical project path map, and opening one text file as a document in front of them.
  'project.entries': obj({ ...project, overview: { type: 'boolean' }, path: { type: 'string', minLength: 1, maxLength: 1024 } }, ['projectId']),
  'project.paths': obj(project),
  'project.openFile': obj({ ...project, path: { type: 'string', minLength: 1, maxLength: 1024 }, compositionId: text, expectedVersion: integer, changeId: text }),
  // What this project is running: a bounded summary a person may read.
  'project.runs': obj({ ...project, limit: { type: 'integer', minimum: 1, maximum: 50 } }, ['projectId']),
  'project.work.read': obj({ ...project, limit: { type: 'integer', minimum: 1, maximum: 8 } }, ['projectId']),
  'project.graph.read': obj({ ...project, knownRevision: text, claimsOnly: { type: 'boolean' }, knownTurns: { type: 'array', maxItems: 4096, items: { type: 'string', maxLength: 80 } } }, ['projectId']),
  'project.graph.synthesize': obj({
    ...project,
    force: { type: 'boolean' },
    statusOnly: { type: 'boolean' },
    wait: { type: 'boolean' },
    language: { type: 'string', enum: ['en', 'zh-CN'] },
  }, ['projectId']),
  'project.tableSnapshot': obj({ ...project, resource: ref }),
  'graph.read': obj({
    ...project,
    mode: { type: 'string', enum: ['overview', 'node', 'support', 'search'] },
    nodeId: { type: 'string', minLength: 1, maxLength: 256 },
    claimId: { type: 'string', minLength: 1, maxLength: 256 },
    path: { type: 'string', minLength: 1, maxLength: 1024 },
    figureRevision: { type: 'string', pattern: '^fr-[a-f0-9]{32}$' },
    entity: obj({
      resource: ref,
      namespace: { type: 'string', minLength: 1, maxLength: 128 },
      keyColumn: { type: 'string', minLength: 1, maxLength: 256 },
      keys: { ...array(text), minItems: 1, maxItems: 500, uniqueItems: true },
    }, ['keys']),
    inputResource: ref,
    query: { type: 'string', minLength: 1, maxLength: 200 },
    before: { type: 'string', minLength: 1, maxLength: 64 },
    limit: { type: 'integer', minimum: 1, maximum: 200 },
    cursor: { type: 'string', minLength: 1, maxLength: 512 },
  }, ['projectId']),
  'graph.digest': obj({
    ...project,
    maxTokens: { type: 'integer', minimum: 80, maximum: 1200 },
    includeToolHints: { type: 'boolean' },
  }, ['projectId']),
  'notes.propose': obj({
    ...project, changeId, expectedVersion: positive, expectedRevision: integer, baseDigest: digest,
    changes: { ...array(obj({ line: positive, text: { type: 'string', minLength: 1, maxLength: 4096 } })), minItems: 1, maxItems: 16 },
    sources: { ...array(ref), maxItems: 8, uniqueItems: true },
  }, ['projectId', 'changeId', 'expectedVersion', 'expectedRevision', 'baseDigest', 'changes']),
  'notes.branches': obj(project),
  'notes.merge': obj({
    ...project, changeId, preview: digest, reason: { type: 'string', minLength: 1, maxLength: 1024 },
    dismiss: { const: true },
    choices: { ...array({ oneOf: [
      obj({ line: positive, branchId: changeId }), obj({ line: positive, current: { const: true } }),
      obj({ line: positive, text: { type: 'string', minLength: 1, maxLength: 4096 } }),
    ] }), maxItems: 256 },
  }, ['projectId', 'changeId', 'preview', 'reason']),
  'notes.append': obj({
    ...project,
    changeId,
    mode: { enum: ['replace', 'extend'] },
    sessionId: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$' },
    title: { type: 'string', minLength: 1, maxLength: 160 },
    sections: obj({
      question: { type: 'string', maxLength: 4096 },
      dataAndMethod: { type: 'string', maxLength: 8192 },
      keyResults: { type: 'string', maxLength: 16384 },
      choices: { type: 'string', maxLength: 8192 },
      files: { type: 'string', maxLength: 16384 },
      todo: { type: 'string', maxLength: 8192 },
    }, []),
    body: { type: 'string', maxLength: 32768 },
    checks: {
      type: 'array',
      maxItems: 16,
      items: obj({
        path: { type: 'string', minLength: 1, maxLength: 512 },
        rows: { type: 'integer', minimum: 0 },
        rowKey: { type: 'object', maxProperties: 4, additionalProperties: { anyOf: [{ type: 'string', maxLength: 256 }, { type: 'number' }] } },
        equals: { type: 'object', maxProperties: 8, additionalProperties: { anyOf: [{ type: 'string', maxLength: 256 }, { type: 'number' }] } },
        label: { type: 'string', maxLength: 200 },
      }, ['path']),
    },
    replies: {
      type: 'array',
      maxItems: 16,
      items: obj({
        annotationId: changeId,
        expectedVersion: positive,
        handoffEpoch: positive,
        text: { type: 'string', minLength: 1, maxLength: 16384 },
        changeId,
        replyTo: changeId,
        resolve: { type: 'boolean' },
      }, ['annotationId', 'text']),
    },
  }, ['projectId', 'changeId', 'title']),
  // One run as ordinary files in a new folder, with where they came from and what was checked.
  'action.export': obj({ ...op, destination: { type: 'string', minLength: 1, maxLength: 240 }, unsaved: { enum: ['leave', 'include'] } }, ['projectId', 'operationId']),
  // Dry run: check a body against an operation's schema without doing anything.
  'protocol.validate': obj({ method: text, body: record }),
  'project.doctor': obj({ ...project, intent: { enum: ['run-r', 'edit-documents', 'inspect-tables', 'present'] } }, ['projectId']),
  'session.browser.pair': obj({ path: text }, []),
  'session.browser.revoke': obj({ sessionId: text }),
  'capability.configure': obj({ ...project, expectedVersion: integer, changeId: text, enabled: { type: 'array', items: text, maxItems: 32, uniqueItems: true } }),
  'skill.list': obj(project),
  'skill.read': obj({ ...project, skillId: text, expectedDigest: { anyOf: [ref.properties.version, { type: 'null' }] } }, ['projectId', 'skillId']),
  'resource.write': obj({
    ...project,
    path: { type: 'string', minLength: 1, maxLength: 1024 },
    content: { type: 'string', maxLength: 16 * 1024 * 1024 },
    expectedDigest: { anyOf: [{ type: 'string', pattern: '^([a-f0-9]{64}|none|any)$' }, { type: 'null' }] },
    mode: { enum: ['replace', 'append'] },
    changeId,
    sessionId: { type: 'string', minLength: 1, maxLength: 160 },
    agent: { type: 'string', minLength: 1, maxLength: 80 },
    ensureNewline: { type: 'boolean' },
  }, ['projectId', 'path', 'content', 'expectedDigest']),
  'data.plot': obj({ ...project, resource: ref, x: text, y: text, maxPoints: positive, keyColumn: text }, ['projectId', 'resource', 'x', 'y']),
  'data.compare': obj({ ...project, left: ref, right: ref, options: obj({ leftKey: text, rightKey: text, leftNamespace: text, rightNamespace: text, mapping: { const: 'equal-string' }, leftField: text, rightField: text, join: { enum: ['left', 'inner', 'full'] } }) }),
  'data.diff': obj({
    ...project,
    before: { type: 'string', minLength: 1, maxLength: 1024 },
    after: { type: 'string', minLength: 1, maxLength: 1024 },
    entityKey: { anyOf: [text, { type: 'array', minItems: 1, maxItems: 4, items: text }] },
  }, ['projectId', 'before', 'after']),
  'media.describe': obj({ ...project, resource: ref }),
  // A conversation the person starts in Rho: their words, under a request identity they hold.
  'conversation.start': obj({ ...project, keepAnswer: { type: 'boolean' }, changeId, text: { type: 'string', minLength: 1, maxLength: 16384 }, backend: agentBackend, config: choices, contexts: { ...array(digest), maxItems: 8 }, uiContext: uiLocationSchema,
    continue: obj({ session: { type: 'string', pattern: '^x-[a-f0-9]{64}$' }, copy: { type: 'boolean' }, mode: { enum: ['native', 'context-fork'] } }, ['session']) }, ['projectId', 'changeId', 'text']),
  'conversation.send': obj({ ...project, keepAnswer: { type: 'boolean' }, conversationId: changeId, changeId, text: { type: 'string', minLength: 1, maxLength: 16384 }, contexts: { ...array(digest), maxItems: 8 }, uiContext: uiLocationSchema, continuationOf: changeId }, ['projectId','conversationId','changeId','text']),
  'conversation.permission': obj({ ...project, conversationId: changeId, turnId: changeId, permissionId: changeId, optionId: { type: 'string', minLength: 1, maxLength: 256 } }),
  'conversation.stop': obj({ ...project, conversationId: changeId, turnId: changeId }),
  'conversation.decide': obj({ ...project, conversationId: changeId, turnId: changeId, changeId, decision: { enum: ['accepted', 'needs-changes'] }, basis: { enum: ['verified', 'understood'] }, note: { type: 'string', maxLength: 4096 }, falsifier: { type: 'string', maxLength: 2048 } }, ['projectId', 'conversationId', 'turnId', 'changeId', 'decision']),
  'conversation.read': obj({ ...project, fullAnswer: { type: 'boolean' }, conversationId: changeId, turnId: changeId, afterVersion: integer, before: integer, limit: { type: 'integer', minimum: 1, maximum: 200 } }, ['projectId', 'conversationId']),
  'conversation.list': obj({ ...project, trashed: { type: 'boolean' } }, ['projectId']),
  'conversation.trash': obj({ ...project, conversationId: changeId }),
  'conversation.restore': obj({ ...project, conversationId: changeId }),
  'conversation.delete': obj({ ...project, conversationId: changeId }),
  // The person's Agent and its settings (model, effort, mode…) among those the Agent offers.
  'conversation.configure': obj({ ...project, conversationId: changeId, configId: choiceText, value: choiceValue }),
  'conversation.settings.read': obj(project),
  'conversation.settings.update': obj({ ...project, expectedVersion: integer, backend: { anyOf: [agentBackend, { type: 'null' }] }, choices: { type: 'object', maxProperties: 20, propertyNames: agentBackend, additionalProperties: choices }, describe: obj({ enabled: { type: 'boolean' } }, ['enabled']) }, ['projectId', 'expectedVersion']),
  'conversation.settings.check': obj({ ...project, backend: agentBackend }),
  // An ACP Agent the person adds or removes for new conversations: the program (on PATH or a path) and its arguments.
  'conversation.agents.add': obj({ ...project, command: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 4096 } } }),
  'conversation.agents.remove': obj({ ...project, backend: { type: 'string', pattern: '^acp:[a-z0-9][a-z0-9-]{0,39}$' } }),
  // Ephemeral zero-tool inline Notebook AI code generation and next-step suggestions using the person's configured Agent.
  'conversation.code': obj({
    ...project,
    mode: { enum: ['generate', 'suggest'] },
    language: { enum: ['r', 'python'] },
    intent: { type: 'string', maxLength: 2000 },
    currentCode: { type: 'string', maxLength: 16000 },
    notebook: { type: 'string', minLength: 1, maxLength: 128 },
    backend: agentBackend,
    locale: { type: 'string', maxLength: 32 },
  }, ['projectId', 'mode', 'language']),
  // Claude Code or Codex running outside Rho, given this project and told how to start Rho's MCP server.
  'session.connect': obj({ ...project, agent: outsideAgent }),
  'session.instructions': obj(project)
};

// Every owner-declared operation and response comes from the snapshot, scoped once.
for (const [method, contract] of Object.entries(ownerOperations)) operations[method] = scoped(contract.inputSchema);
for (const [method, schema] of Object.entries(ownerSchemaRecord('annotations', 'inputs'))) operations[method] = scoped(schema);


const condition = { ...project, compositionId: changeId, expectedVersion: integer, changeId };
const view = { ...base.operations['composition.put'].properties.views.items, additionalProperties: false };
view.properties.bindings = { type: 'object', additionalProperties: { oneOf: [ref, obj({ documentId: ref.properties.version, version: positive }), obj({ kind: { const: 'live-document' }, documentId: ref.properties.version })] } };
operations['composition.put'].properties.views.items = view;
view.properties.presentation = obj({ emphasis: { enum: ['normal', 'highlight'] } });
const node = { oneOf: [obj({ id: changeId, kind: { const: 'group' }, children: { ...array(changeId), maxItems: 256, uniqueItems: true }, presentation: presentationSchemas.GroupPresentation }, ['id', 'kind', 'children']), obj({ ...view.properties, kind: { const: 'view' }, protected: { type: 'boolean' } }, [...view.required, 'kind'])] };
const compositionMetaFields = {
  title: { anyOf: [{ type: 'string', maxLength: 120 }, { type: 'null' }] },
  purpose: { anyOf: [{ type: 'string', maxLength: 240 }, { type: 'null' }] },
  linkedSessionId: { anyOf: [changeId, { type: 'null' }] },
  linkedTaskId: { anyOf: [changeId, { type: 'null' }] },
};
const applyOperation = { oneOf: [
  obj({ op: { const: 'replace' }, rootId: changeId, nodes: { ...array(node), minItems: 1, maxItems: 256 } }),
  obj({ op: { const: 'insert' }, parentId: changeId, index: integer, node }),
  obj({ op: { const: 'move' }, id: changeId, parentId: changeId, index: integer }),
  obj({ op: { const: 'remove' }, id: changeId }),
  obj({ op: { const: 'props' }, id: changeId, props: record }),
  obj({ op: { const: 'bind' }, id: changeId, bindings: view.properties.bindings }),
  obj({ op: { const: 'meta' }, ...compositionMetaFields }, ['op']),
] };
operations['composition.apply'] = obj({
  ...condition,
  operations: { ...array(applyOperation), minItems: 1, maxItems: 256 },
  meta: obj(compositionMetaFields, []),
}, ['projectId', 'compositionId', 'expectedVersion', 'changeId', 'operations']);
operations['composition.undo'] = obj(condition);
operations['composition.delete'] = obj(condition);
operations['view.protection.set'] = obj({ ...condition, viewId: changeId, protected: { type: 'boolean' } });
operations['view.close'] = obj({ ...operations['view.close'].properties, changeId }, operations['view.close'].required);
const selectionScope = { oneOf: [obj({ kind: { const: 'caller' } }), obj({ kind: { enum: ['view', 'shared'] }, id: changeId })] };
const documentRange = obj({ documentId: text, version: positive, from: integer, to: integer });
operations['interaction.selection.read'] = obj({ ...project, scope: selectionScope });
const figureSelectionOrigin = obj({
  kind: { const: 'figure' },
  revision: { type: 'string', pattern: '^fr-[a-f0-9]{32}$' },
  selectionId: { type: 'string', pattern: '^f-[a-f0-9]{16}$' },
  page: positive,
}, ['kind', 'revision', 'selectionId']);
operations['interaction.selection.set'] = obj({ ...project, scope: selectionScope, expectedVersion: integer, changeId, selection: { oneOf: [obj({ document: documentRange }), obj({ resource: ref, entities: { ...array(text), minItems: 1, maxItems: 1024, uniqueItems: true }, origin: figureSelectionOrigin }, ['resource', 'entities']), { type: 'null' }] } });
// Task map: the words are the Agent's. Kinds, states, tones, roles and form names
// are open identifiers; schemas bound only their shape and size.
// The Agent's words may be any script; prototype keys are refused.
const word = { type: 'string', minLength: 1, maxLength: 64, pattern: '^\\S+$', not: { enum: ['__proto__', 'constructor', 'prototype'] } };
const hint = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,31}$' };
const phrase = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const term = obj({ label: phrase(80), tone: hint, role: hint, icon: hint, description: phrase(240) }, ['label']);
const terms = { type: 'object', maxProperties: 64, propertyNames: word, additionalProperties: { anyOf: [term, { type: 'null' }] } };
const mapTarget = { type: 'string', pattern: '^(map:[a-z0-9-]{1,32}|item:[A-Za-z0-9._:@-]{1,128})$' };
const formParams = { type: 'object', maxProperties: 16 };
const taskItem = obj({ id: changeId, kind: word, state: word, title: phrase(160), group: phrase(60), summary: phrase(280),
  lines: { ...array(obj({ label: phrase(40), text: phrase(280), tone: hint, judgment: { type: 'boolean' } }, ['text'])), maxItems: 12 },
  progress: obj({ done: integer, total: positive, unit: phrase(24) }, ['done']), view: changeId,
  // The exact artifact version this item produced or works on. An item may name an
  // artifact that is registered later; the shell resolves it before drawing a link
  // and never guesses which artifact an item meant.
  artifact: obj({ id: text, version: digest }, ['id', 'version']),
  from: { ...array(changeId), maxItems: 16, uniqueItems: true } }, ['id', 'kind', 'state', 'title']);
operations['evidence.preview'] = obj({ ...project, annotationId: changeId });
operations['evidence.export'] = obj({ ...project, annotationId: changeId, exportId: changeId, expectedDigest: digest });
const visualPages = { enum: ['overview', 'studio', 'graph', 'skills', 'review', 'agent', 'settings', 'console', 'notebook', 'rho-skills', 'files', 'plugins', 'processes'] };
const visualViewport = obj({ width: { type: 'integer', minimum: 320, maximum: 1920 }, height: { type: 'integer', minimum: 240, maximum: 1600 }, dpr: { type: 'number', minimum: 1, maximum: 2 } }, ['width', 'height']);
const visualTheme = obj({ palette: phrase(40), scheme: { enum: ['light', 'dark'] } }, []);
const visualLines = { type: 'string', pattern: '^[1-9][0-9]{0,5}(?:-[1-9][0-9]{0,5})?$' };
operations['capture.export'] = obj({
  ...project,
  mode: { enum: ['shot', 'replay'] },
  format: { enum: ['png', 'gif', 'mp4', 'webm'] },
  page: visualPages,
  workspace: changeId,
  conversationId: changeId,
  panel: { enum: ['none', 'agent', 'notes'] },
  replayAt: { anyOf: [integer, { type: 'null' }] },
  chrome: { enum: ['full', 'stage'] },
  granularity: { enum: ['chapter', 'step'] },
  width: { type: 'integer', minimum: 200, maximum: 2560 },
  fps: { type: 'integer', minimum: 1, maximum: 30 },
  viewport: obj({ width: { type: 'integer', minimum: 200, maximum: 2560 }, height: { type: 'integer', minimum: 200, maximum: 1600 } }),
  dpr: { type: 'number', minimum: 1, maximum: 2 },
  exportId: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,80}$' },
}, ['projectId']);
operations['visual.read'] = obj({
  ...project,
  mode: { enum: ['both', 'shot', 'tree', 'scan'] },
  preset: { enum: ['delta', 'integrity', 'gallery', 'empathy'] },
  targets: { type: 'array', maxItems: 9, items: { type: 'string', minLength: 1, maxLength: 512 } },
  target: { enum: ['live', 'headless', 'node'] },
  page: visualPages,
  workspace: changeId,
  conversationId: changeId,
  panel: { enum: ['none', 'agent', 'notes'] },
  replayAt: { anyOf: [integer, { type: 'null' }] },
  chrome: { enum: ['full', 'stage', 'companion'] },
  view: changeId,
  note: { type: 'string', minLength: 1, maxLength: 256 },
  lines: visualLines,
  format: { enum: ['webp', 'png'] },
  maxWidth: { type: 'integer', minimum: 320, maximum: 1920 },
  viewport: obj({ width: { type: 'integer', minimum: 320, maximum: 1920 }, height: { type: 'integer', minimum: 240, maximum: 1600 } }, ['width', 'height']),
  dpr: { type: 'number', minimum: 1, maximum: 2 },
}, ['projectId']);
operations['visual.session.sync'] = obj({
  ...project,
  tabId: changeId,
  windowRole: { enum: ['primary', 'companion'] },
  visible: { type: 'boolean' },
  viewport: visualViewport,
  theme: visualTheme,
  address: obj({
    page: visualPages,
    workspace: changeId,
    conversationId: changeId,
    panel: { enum: ['none', 'agent', 'notes'] },
    replayAt: { anyOf: [integer, { type: 'null' }] },
    chrome: { enum: ['full', 'stage', 'companion'] },
    activeViewId: changeId,
    note: changeId,
    lines: visualLines,
  }, []),
  tree: record,
}, ['projectId', 'tabId', 'visible', 'viewport', 'address']);
operations['task.map.read'] = obj(project);
operations['task.map.declare'] = obj({ ...project, expectedVersion: integer, changeId, question: { anyOf: [phrase(240), { type: 'null' }] }, compositionId: { anyOf: [changeId, { type: 'null' }] }, vocabulary: obj({ kinds: terms, states: terms }, []), items: { ...array(taskItem), maxItems: 256 }, remove: { ...array(changeId), maxItems: 256, uniqueItems: true }, next: { ...array(changeId), maxItems: 16, uniqueItems: true } }, ['projectId', 'expectedVersion', 'changeId']);
operations['task.map.present'] = obj({ ...project, expectedVersion: integer, changeId, target: mapTarget, form: hint, params: formParams, focus: { anyOf: [changeId, { type: 'null' }] }, reason: phrase(160) }, ['projectId', 'expectedVersion', 'changeId', 'target']);
operations['task.map.respond'] = obj({ ...project, expectedVersion: integer, changeId, target: mapTarget, action: { enum: ['pin', 'unpin', 'revert', 'accept', 'dismiss'] }, form: hint, params: formParams, suggestionId: changeId }, ['projectId', 'expectedVersion', 'changeId', 'target', 'action']);
operations['context.create'] = obj({ ...operations['context.create'].properties, annotations: { ...array(obj({ annotationId: changeId, version: positive })), minItems: 1, maxItems: 128 }, changeId, expectedVersion: { const: 0 } }, ['projectId']);
for (const method of ['workspace.save', 'workspace.export']) operations[method] = obj({ ...operations[method].properties, format: { enum: [1, 2, 3] } }, operations[method].required);
operations['workspace.restore'] = obj({
  ...operations['workspace.restore'].properties,
  stopLiveRuntimes: { type: 'boolean' },
  interruptExecutingRuntimes: { type: 'boolean' },
  dirtyDocumentsPolicy: { enum: ['reject', 'stash-and-reset'] },
  allowRecentDiskWrites: { type: 'boolean' },
  quiescentWindowMs: { type: 'integer', minimum: 0, maximum: 300000 },
}, operations['workspace.restore'].required);
operations['context.create'].properties.region = obj({ page: positive, x: { type: 'number', minimum: 0 }, y: { type: 'number', minimum: 0 }, width: { type: 'number', exclusiveMinimum: 0 }, height: { type: 'number', exclusiveMinimum: 0 }, units: { enum: ['pixels', 'points'] } });
// Application refinements of owner operations keep their owner schema and add the
// one relation this application enforces.
operations['binding.activity'] = { ...operations['binding.activity'], required: ['projectId'], allOf: [{ if: { required: ['source'] }, then: { required: ['source', 'taskId', 'query'] }, else: { not: { anyOf: [{ required: ['taskId'] }, { required: ['query'] }] } } }] };
operations['view.observe'] = presentationSchemas.VisibilityInput;
operations['view.observations.read'] = presentationSchemas.VisibilityReadInput;
for (const [method, schema] of Object.entries({ 'workspace.observe': enhancementSchemas.PresentationReadInput, 'workspace.enhance': enhancementSchemas.EnhanceInput, 'capability.index': discoverySchemas.IndexInput, 'capability.resolve': discoverySchemas.ResolveInput })) operations[method] = schema;
operations['task.routing.put'] = { ...routeSchemas.RouteInput };
operations['session.grant'].properties.profile = { enum: ['layered-business', 'layered-presentation'] };
operations['session.grant'].properties.methods.items = { enum: Object.keys(operations).filter(m => agentAccess(m) !== 'never').sort() };

const documentSchema = ownerSchema('documents', 'documentSchema');
const documentSummarySchema = ownerSchema('documents', 'documentSummarySchema');
// A registered resource's format is the declaration's format: owner-specific and
// therefore open by key, but every declared media field is named so a consumer can
// read it without guessing.
const resourceFormat = { type: 'object', properties: { mimeType: text, encoding: text, observation: text, columns: array(record), key: { anyOf: [record, { type: 'null' }] }, classes: array(text), pages: positive, width: { type: 'number' }, height: { type: 'number' } }, additionalProperties: true };
export const resourceSchema = { ...base.definitions.resource, additionalProperties: true, properties: { ...base.definitions.resource.properties, kind: { enum: ['file', 'table', 'media', 'object', 'plot', 'model'] }, format: { anyOf: [resourceFormat, { type: 'string' }] } } };
const retainedPlan: any = base.definitions.run.properties.plan;
// A retained run reports exactly what the execution bridge keeps: the original
// request digest and body, the Core identity, distinct delivery/execution facts and
// the bounded native/usage reports. Open payloads stay open where the owner owns
// them (native, interpretation, provenance); required facts stay required.
export const runSchema = { ...base.definitions.run, additionalProperties: false, properties: {
  ...base.definitions.run.properties,
  request: { type: 'object', additionalProperties: true },
  core: obj({ caller: identity, requestId: identity }, ['caller', 'requestId']),
  native: { anyOf: [contract.nativeRunSchema, { type: 'null' }] },
  integrity: contract.integrityReportSchema,
  domain: contract.domainReportSchema,
  interpretation: { type: 'object', additionalProperties: true },
  plan: { ...retainedPlan, properties: { ...retainedPlan.properties, source: contract.planSourceSchema, completion: { type: ['string', 'null'] } } },
  lastCli: contract.cliSchema,
  checks: contract.checkSchema,
  evidence: contract.runEvidenceSchema,
  cancellation: contract.cancellationSchema
} };
const selection = { ...base.definitions.selection, properties: { ...base.definitions.selection.properties, namespace: text } };
const definitions = { ...base.definitions, document: documentSchema, run: runSchema, resource: resourceSchema, selection, declaration: ownerSchema('entry-files', 'declarationSchema'), executionInput: ownerSchema('execution', 'input'), requirements: ownerSchema('entry-requirements', 'requirementsSchema') };
const artifactFacts = response({ observationIssues: array(text), integrity: contract.integrityReportSchema, domain: contract.domainReportSchema, resources: array(resourceSchema) }, ['integrity', 'domain']);

// Layer one: every operation an owner declares takes that owner's response schema.
// Layer two: the application adds the facts Rho itself puts in the reply. Writing it
// in this order means an owner's schema is never silently replaced by a Rho copy,
// and an application override is always visible as such.
const ownerResponses: Record<string, any> = {};
for (const [method, ownerContract] of Object.entries(ownerOperations)) ownerResponses[method] = ownerContract.outputSchema;
for (const [method, schema] of Object.entries(ownerSchemaRecord('annotations', 'outputs'))) ownerResponses[method] = schema;

const catalog = { ...contract.capabilityCatalogSchema };
// A conversation started in Rho and one of its messages: the person's words, the Agent's visible
// text and tool steps in order, and how the message ended. Hidden reasoning is never kept.
// A list reads a conversation from its summary: the Agent's own title for the session, the
// Agent and adapter, the last model, the person's choices, reported usage and cost, the session
// identity and whether it is in the trash.
const conversationSummary = response({ conversationId: text, title: text, client: text, principal: { anyOf: [text, { type: 'null' }] }, createdAt: text, updatedAt: text, version: integer, turns: integer, state: { enum: ['idle', 'running', 'completed', 'failed', 'stopped', 'unknown'] }, lastAt: text,
  backend: text, agentTitle: { anyOf: [text, { type: 'null' }] }, adapter: { anyOf: [response({ name: text, version: text }, ['name']), { type: 'null' }] }, model: { anyOf: [text, { type: 'null' }] }, config: choices, turnLimit: { type: 'boolean' }, waitingPermission: { type: 'boolean' },
  usage: { anyOf: [response({ used: { type: 'number', minimum: 0 }, size: { type: 'number', minimum: 0 }, cost: { anyOf: [response({ amount: { type: 'number' }, currency: text }), { type: 'null' }] } }), { type: 'null' }] },
  costUsd: { anyOf: [{ type: 'number' }, { type: 'null' }] }, sessionId: { anyOf: [text, { type: 'null' }] }, trashedAt: { anyOf: [text, { type: 'null' }] },
  origin: { anyOf: [response({ producer: text, where: text, copyOf: text, mode: { enum: ['native', 'context-fork'] } }, ['producer', 'where']), { type: 'null' }] } },
  ['conversationId', 'title', 'client', 'principal', 'createdAt', 'updatedAt', 'version', 'turns', 'state', 'lastAt']);
const sessionObservation = ownerSchema('agent-session', 'sessionObservationSchema');
// What one Agent offered, from a check or a conversation's first session, and the person's choices.
const offered = response({ at: text, source: { enum: ['check', 'conversation'] }, adapter: { anyOf: [response({ name: text, version: text }, ['name']), { type: 'null' }] }, options: array(ownerSchema('agent-session', 'configOptionSchema')), omitted: integer });
const agentSettings = response({ version: integer, updatedAt: { anyOf: [text, { type: 'null' }] }, backend: { anyOf: [agentBackend, { type: 'null' }] }, serviceBackend: { enum: ['claude-acp', 'codex-acp', 'claude-cli', 'acp'] },
  choices: { type: 'object', propertyNames: agentBackend, additionalProperties: choices }, offered: { type: 'object', propertyNames: agentBackend, additionalProperties: offered }, checking: array(agentBackend),
  // Whether a model describes the files a message writes; the facts are read either way.
  describe: response({ enabled: { type: 'boolean' } }),
  // Which Agents this service can start, without starting them.
  agents: { type: 'object', propertyNames: agentBackend, additionalProperties: response({ found: { type: 'boolean' }, problem: text, name: { anyOf: [text, { type: 'null' }] } }, ['found']) },
  // The ACP Agents the person added, and those Rho knows that are installed here and not added yet.
  added: array(response({ backend: agentBackend, name: text, command: array(text), addedAt: text })),
  installed: array(response({ id: text, name: text, command: array(text) })),
  // Cold-read local Agents (desktop apps and CLIs) detected on this computer, including non-ACP clients.
  detected: array(response({
    id: text,
    name: text,
    kind: { enum: ['desktop', 'cli', 'both'] },
    configured: { type: 'boolean' },
    hasRhoSkill: { type: 'boolean' },
    panelBackend: { anyOf: [agentBackend, { type: 'null' }] },
    directConnect: { anyOf: [outsideAgent, { type: 'null' }] },
    acpCommand: array(text),
  }, ['id', 'name', 'kind', 'configured'])) }, ['version', 'updatedAt', 'backend', 'serviceBackend', 'choices', 'offered', 'checking']);
// A tool step keeps its original identity, the Agent's bounded human title, its ACP
// category and one identifying input (command, path, pattern or query), for a command the
// Agent's own few words on what it is for (purpose), when it was
// first and last reported, and for a command its exit code and the last lines it printed
// (Agent's commandOutputLimits). Other tool output and reasoning are never part of it.
const conversationStep = response({ detailCut: { type: 'boolean' }, outputOmitted: { type: 'boolean' }, seq: integer, gap: { type: 'boolean' }, kind: { enum: ['text', 'tool', 'error'] }, at: text, startedAt: text, text: { type: 'string' }, cut: { type: 'boolean' }, id: text, tool: text, operation: text,
  title: text, toolKind: { enum: ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'] }, detail: text, purpose: text,
  outcome: { enum: ['requested', 'returned', 'rejected', 'unknown'] }, exitCode: integer,
  output: response({ text: { type: 'string' }, lines: integer, bytes: integer, cut: { type: 'boolean' } }, ['text', 'lines', 'bytes', 'cut']) }, ['kind', 'at']);
const conversationTurn = response({ id: text, by: text, text: { type: 'string' }, sentAt: text, state: { enum: ['running', 'completed', 'failed', 'stopped', 'unknown'] }, startedAt: { anyOf: [text, { type: 'null' }] }, endedAt: { anyOf: [text, { type: 'null' }] }, model: { anyOf: [text, { type: 'null' }] },
  stop: { anyOf: [response({ requestedAt: text, by: text, reason: { enum: ['person', 'closing', 'wall-limit', 'output-limit', 'line-limit', 'identity'] } }), { type: 'null' }] },
  saveFailed: { type: 'boolean' }, structureRevision: integer, nextStepSeq: integer, answerSeq: integer,
  answerStatus: { enum: ['partial', 'missing', 'progress', 'complete', 'candidate', 'absent', 'empty'] },
  keepAnswer: { type: 'boolean' }, answerArchive: response({ state: { enum: ['saved', 'capacity', 'unavailable', 'incomplete'] },
    bytes: integer, sha256: digest }, ['state']),
  answerRange: response({ headBytes: integer, tailBytes: integer, originalBytes: integer,
    reason: { enum: ['transport', 'capacity', 'both'] } }, ['headBytes', 'tailBytes', 'reason']),
  folded: response({ first: integer, last: integer, count: integer }),
  activityFiles: array(response({ path: text, seq: integer })), referencesPartial: { type: 'boolean' },
  losses: response({ tool: integer, answer: integer, observation: integer, permission: integer, output: integer }, []),
  descriptionsPartial: { type: 'boolean' },
  steps: array(conversationStep), omitted: integer, evidence: evidenceSchema, contexts: array(digest), uiContext: uiContextSchema,
  // What the files it wrote hold: facts read from each file, then a model's sentence naming the
  // version it read, the model, how it was given the file (its first lines, the image, or what
  // made it), and what the call cost and on what basis (Rho's describeLimits). The spend sums
  // the message's model calls, those whose cost was estimated and those not known.
  descriptions: array(response({ path: text, version: digest, bytes: integer, modifiedAt: text, observedAt: text, facts: { type: 'string' }, partial: { type: 'boolean' },
    sentence: { anyOf: [response({ text: { type: 'string' }, version: digest, model: { anyOf: [text, { type: 'null' }] }, at: text, facts: { type: 'string' }, strategy: { enum: ['text', 'image', 'context'] }, from: array(text), why: { type: 'string' },
      cost: response({ usd: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] }, basis: { enum: ['reported', 'estimated', 'unknown'] }, note: { type: 'string' } }) }, ['text', 'version', 'model', 'at']), { type: 'null' }] },
    state: { enum: ['describing', 'described', 'facts', 'failed', 'unknown'] }, reason: { type: 'string' } }, ['path', 'version', 'bytes', 'modifiedAt', 'observedAt', 'facts', 'sentence', 'state'])),
  descriptionsOmitted: integer,
  descriptionSpend: response({ calls: integer, usd: { type: 'number', minimum: 0 }, estimated: integer, unknown: integer }),
  decisions: array(response({ changeId: text, requestDigest: digest, decision: { enum: ['accepted', 'needs-changes'] }, basis: { anyOf: [{ enum: ['verified', 'understood'] }, { type: 'null' }] }, note: { anyOf: [{ type: 'string' }, { type: 'null' }] }, falsifier: { anyOf: [{ type: 'string' }, { type: 'null' }] }, by: text, at: text, supersedes: { anyOf: [text, { type: 'null' }] }, results: array(response({ path: text, resource: response({ id: text, version: text }) })) }, ['changeId', 'requestDigest', 'decision', 'note', 'by', 'at', 'supersedes', 'results'])),
  permissions: array(response({ id: text, title: { type: 'string' }, toolCallId: text, details: { type: 'string' }, options: array(response({ id: text, name: text, kind: text })), state: { enum: ['pending', 'selected', 'cancelled'] }, selected: text, delivery: { const: 'unknown' } }, ['id', 'title', 'toolCallId', 'options', 'state'])),
  retry: { anyOf: [response({ attempt: { anyOf: [integer, { type: 'null' }] }, of: { anyOf: [integer, { type: 'null' }] }, status: { anyOf: [integer, { type: 'null' }] }, at: text }), { type: 'null' }] },
  result: { anyOf: [response({ isError: { type: 'boolean' }, kind: { anyOf: [text, { type: 'null' }] }, reason: { anyOf: [text, { type: 'null' }] }, steps: { anyOf: [integer, { type: 'null' }] }, durationMs: { anyOf: [{ type: 'number' }, { type: 'null' }] }, costUsd: { anyOf: [{ type: 'number' }, { type: 'null' }] }, message: { anyOf: [{ type: 'string' }, { type: 'null' }] } }), { type: 'null' }] },
  problem: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  // Project files that changed on disk while the message ran, compared at its start and end.
  files: response({ changed: array(response({ path: text, change: { enum: ['added', 'modified', 'removed'] }, modifiedAt: { anyOf: [text, { type: 'null' }] }, bytes: { anyOf: [integer, { type: 'null' }] } })), omitted: integer, partial: { type: 'boolean' } }),
  // The Agent session this message replaced, when the one before it had ended: what was said
  // before carried over as the record Rho kept, not as a resent request.
  continued: { anyOf: [response({ at: text, earlier: text }, ['at', 'earlier']), { type: 'null' }] }, continuationOf: text }, ['id', 'by', 'text', 'sentAt', 'state', 'steps', 'omitted', 'problem']);
const observationSnapshot = response({
  catalogDigest: digest,
  observationIssues: array(text),
  project: contract.projectRecordSchema,
  catalog,
  documents: array(documentSummarySchema),
  operations: array(runSchema),
  resources: array(resourceSchema),
  compositions: array({ anyOf: [contract.legacyCompositionSchema, contract.structuredCompositionSchema] }),
  feedback: { anyOf: [contract.feedbackConfigurationSchema, { type: 'null' }] },
  presentation: { anyOf: [contract.presentationStateSchema, { type: 'null' }] },
  interactions: { type: 'array', items: contract.selectionChannelSchema, maxItems: 128 },
  taskMap: contract.taskMapStateSchema,
  annotations: { type: 'array', items: { type: 'object', additionalProperties: true }, maxItems: 128 },
  previews: { type: 'array', items: { type: 'object', additionalProperties: true }, maxItems: 32 },
  contexts: { type: 'array', items: { type: 'object', additionalProperties: true }, maxItems: 128 },
  // The calls of the Agents bound to this project, as the activity record keeps them.
  activity: obj({ cursor: integer, retainedFrom: positive, entries: { type: 'array', maxItems: 256, items: { type: 'object', additionalProperties: true, properties: { cursor: positive, principal: text, method: text, at: text, outcome: { enum: ['returned', 'rejected'] } }, required: ['cursor', 'principal', 'method', 'at', 'outcome'] } } }, ['cursor', 'retainedFrom', 'entries']),
  // The Agent sessions with access to this project: no token, only who, what and when.
  agents: { type: 'array', maxItems: 64, items: response({ principal: text, label: { anyOf: [text, { type: 'null' }] }, profile: { anyOf: [text, { type: 'null' }] }, methods: array(text), expiresAt: { anyOf: [text, { type: 'null' }] }, ended: { type: 'boolean' },
    // A session started in Rho names its conversation; one started elsewhere has none here.
    conversationId: { anyOf: [text, { type: 'null' }] },
    // The Agent outside Rho this grant was added to, when the person added it from Rho.
    added: { anyOf: [addedTo, { type: 'null' }] },
    // The MCP client that used this grant, as it named itself (its initialize clientInfo).
    client: { anyOf: [{ type: 'null' }, response({ name: text, version: text }, ['name'])] },
    // Observed transport and live persistent MCP connections for this grant (separate from historical calls).
    transport: { enum: ['mcp-stdio', 'cli-oneshot', 'unknown'] },
    activeConnections: integer,
    // Local browser only. Null means the existing kernel has no active cell for this grant.
    currentCell: { anyOf: [{ type: 'null' }, response({
      cellId: text, language: text, state: { enum: ['queued', 'running'] }, purpose: text,
    }, ['cellId', 'language', 'state'])] },
    connections: {
      type: 'array',
      maxItems: 16,
      items: response({
        connectionId: text,
        transport: { enum: ['mcp-stdio', 'cli-oneshot'] },
        status: { enum: ['connected', 'stale', 'disconnected', 'oneshot'] },
        client: { anyOf: [{ type: 'null' }, response({ name: text, version: text }, ['name'])] },
        connectedAt: text,
        lastSeenAt: text,
        lastCallAt: { anyOf: [text, { type: 'null' }] },
        lastMethod: text,
        disconnectedAt: { anyOf: [text, { type: 'null' }] },
      }, ['connectionId', 'transport', 'status', 'connectedAt', 'lastSeenAt']),
    },
    last: { anyOf: [{ type: 'null' }, response({ at: text, method: text, outcome: { enum: ['returned', 'rejected'] }, operationId: text }, ['at', 'method', 'outcome'])] } }, ['principal', 'label', 'profile', 'methods', 'expiresAt', 'ended', 'last']) },
  // Conversations started in Rho, for the person at this machine; empty for anyone else.
  conversations: { type: 'array', maxItems: 64, items: conversationSummary },
  selection: { anyOf: [selection, { type: 'null' }] },
  bindings: array(contract.bindingSchema),
  cursor: integer,
  host: contract.cliSchema,
  limits: contract.limitReportSchema
});
// Retained snapshots from before the Agents/previews summaries are read through this same contract.
observationSnapshot.required = observationSnapshot.required.filter(key => key !== 'catalogDigest' && key !== 'observationIssues' && key !== 'agents' && key !== 'conversations' && key !== 'previews');

// The default response stays complete. The smaller forms are available only
// to a reader that supplied the digest of its previous complete catalog.
const { catalog: _catalog, ...workspaceFields } = observationSnapshot.properties;
const workspaceRefresh = response({ ...workspaceFields, refresh: { const: 'workspace' } },
  [...observationSnapshot.required.filter(key => key !== 'catalog'), 'catalogDigest', 'refresh']);
const partsRefresh = obj({
  ...observationSnapshot.properties, refresh: { const: 'parts' }, changes: array(text),
}, ['refresh', 'catalogDigest', 'cursor', 'changes']);
const activityRefresh = obj({
  refresh: { const: 'activity' }, catalogDigest: digest, cursor: integer,
  activity: workspaceFields.activity, agents: workspaceFields.agents, host: workspaceFields.host,
}, ['refresh', 'catalogDigest', 'cursor', 'activity', 'agents']);

const openAnnotationHint = response({
  annotationId: text,
  version: positive,
  kind: text,
  anchorSummary: text,
  author: text,
  preview: text,
  unread: { type: 'boolean' },
  handedOff: { type: 'boolean' },
}, ['annotationId', 'version', 'anchorSummary', 'preview', 'unread']);
const openAnnotationsField = { type: 'array', items: openAnnotationHint, maxItems: 16 };
const structuredComposition = contract.structuredCompositionSchema;
const composition = { anyOf: [contract.legacyCompositionSchema, structuredComposition] };
const taskMap = { ...contract.taskMapStateSchema, properties: { ...contract.taskMapStateSchema.properties, receipt: obj({ changeId: identity, requestDigest: digest, kind: { enum: ['declare', 'present', 'respond'] }, author: text, version: positive, at: { type: 'string', format: 'date-time' }, outcome: contract.taskMapReceiptField }, ['changeId', 'kind', 'author', 'version', 'at']) } };

const noteAuthor = { changeId, author: text, label: text, at: text, requestDigest: digest };
const noteBranch = obj({ ...noteAuthor, sources: array(ref),
  changes: array(obj({ line: positive, from: integer, before: text, text })) });
const noteDecision = obj({ ...noteAuthor, reason: text, preview: digest, beforeDigest: digest, afterDigest: digest,
  beforeVersion: positive, version: positive, editId: { anyOf: [text, { type: 'null' }] },
  status: { enum: ['saved', 'applied', 'unchanged', 'dismissed', 'unknown'] },
  results: array(obj({ line: positive, current: { type: 'string' }, text: { type: 'string' },
    source: { enum: ['automatic', 'current', 'branch', 'custom'] }, branchIds: array(changeId) })) });
const noteBase = { documentId: digest, baseVersion: positive, baseRevision: integer, baseDigest: digest, branches: array(noteBranch) };
const noteReview = obj({ ...noteBase, preview: digest, version: positive, revision: integer, dirty: { type: 'boolean' },
  lines: array(obj({ line: positive, before: text, current: { type: 'string' }, conflict: { type: 'boolean' } })),
  blocked: { type: 'string' } });

export const responses: Record<string, any> = { ...base.responses, ...ownerResponses, ...extensionResponses, ...layoutTemplateResponses,
  'project.work.read': projectWorkSchema(sessionObservation),
  'project.open': { ...contract.projectRecordSchema, properties: { ...contract.projectRecordSchema.properties, host: contract.cliSchema }, required: [...contract.projectRecordSchema.required, 'host'] },
  'project.pick': response({ cancelled: { type: 'boolean' }, project: { anyOf: [contract.projectSummarySchema, { type: 'null' }] } }),
  'project.source.pick': response({ cancelled: { type: 'boolean' }, selection: { anyOf: [response({ selectionId: text, id: text, root: text, name: text, empty: { type: 'boolean' } }, ['selectionId', 'id', 'root', 'name']), { type: 'null' }] } }),
  'project.source.add': response({ cancelled: { type: 'boolean' }, project: { anyOf: [contract.projectSummarySchema, { type: 'null' }] } }),
  'project.createWorkspace': contract.projectSummarySchema,
  'project.create': contract.projectSummarySchema,
  'project.remove': response({ project: contract.projectSummarySchema, stopped: response({ conversations: integer, sessions: integer, terminals: integer, commands: integer }) }),
  'project.reveal': response({ revealed: { type: 'boolean' }, path: text }),
  'project.restore': contract.projectSummarySchema,
  'project.list': array(contract.projectSummarySchema),
  'action.export': response({ destination: text, state: { const: 'complete' }, partial: { type: 'boolean' }, exported: integer, provenanceDigest: digest,
    files: array(response({ role: { enum: ['script', 'unsaved-script', 'output'] }, path: text, state: { enum: ['exported', 'not-written', 'changed', 'not-retained', 'left-out'] }, file: text, bytes: integer, sha256: text, check: text, reason: text }, ['role', 'path', 'state'])) }),
  // A run reports two different things and never merges them: the files its plan
  // asked the producer to write, and what is on disk now. Neither one is an
  // integrity check; only artifact.check verifies bytes against the inventory.
  'project.runs': response({ runs: array(response({
    operationId: text, action: text, execution: text, delivery: text, acceptedAt: text, author: text,
    declared: array(response({ path: text, present: { type: 'boolean' }, bytes: integer })),
    missing: array(text),
    completion: { enum: ['present', 'absent'] },
    integrity: { enum: ['unchecked', 'declared', 'incomplete', 'verified', 'not-applicable'] },
    domain: { enum: ['unchecked', 'checked'] },
    // Runs of one script share this digest; that is how a retry is recognised.
    script: { anyOf: [text, { type: 'null' }] },
    // A stable key for the file the run was submitted from, with the path itself
    // withheld: submissions of one file share it, so a retry chain is visible
    // without this summary disclosing the project's file names.
    sourceKey: { anyOf: [text, { type: 'null' }] },
    hasStderr: { type: 'boolean' },
    // When Core observed the process spawn and its exit; null until it did, and the end stays
    // null when the process went without an observed exit.
    startedAt: { anyOf: [text, { type: 'null' }] }, endedAt: { anyOf: [text, { type: 'null' }] },
    // A stop request and what Core reported afterwards, kept apart: "requested" and
    // "signalled" are not stopped; only an ended process is.
    stop: { anyOf: [{ type: 'null' }, response({ requestedAt: text, by: text, state: { enum: ['requested', 'signalled', 'stopped', 'finished-first', 'unconfirmed'] }, exit: { anyOf: [text, { type: 'null' }] } })] },
    // The failed or unknown run this one repairs, under its own new identity.
    repairOf: { anyOf: [text, { type: 'null' }] }
  })), total: integer, truncated: { type: 'boolean' } }),
  'protocol.validate': response({ method: text, valid: { type: 'boolean' }, problems: array(response({ path: text, keyword: text, message: text, fix: text })), requires: array(text) }),
  // A passing check carries no remedy, so the remedy is a possibly-empty string.
  'project.doctor': response({ ok: { type: 'boolean' }, checks: array(response({ id: text, state: { enum: ['ok', 'warn', 'fail'] }, detail: text, remedy: { type: 'string' } })), intent: { anyOf: [response({ id: text, methods: array(text), missing: array(text), ready: { type: 'boolean' } }), { type: 'null' }] } }),
  'project.entries': response({
    entries: array(response({ path: text, name: text, kind: { enum: ['file', 'folder'] }, bytes: integer, hidden: { type: 'boolean' }, modifiedAt: { type: 'string', format: 'date-time' } }, ['path', 'name', 'kind', 'bytes', 'hidden'])),
    total: integer, truncated: { type: 'boolean' }, roots: array(text), path: { type: 'string', maxLength: 1024 },
    projectRoot: text,
    sources: array(response({ id: text, alias: text, name: text, root: text }, ['id', 'alias', 'name', 'root'])),
  }, ['entries', 'total', 'truncated', 'roots', 'path']),
  'project.paths': response({
    projectId: text,
    name: text,
    kind: { enum: ['folder', 'managed-workspace'] },
    root: text,
    rootExists: { type: 'boolean' },
    notesPath: text,
    sources: array(response({ id: text, alias: text, name: text, root: text, status: { enum: ['available', 'missing', 'moved'] } }, ['id', 'alias', 'name', 'root', 'status'])),
    remotePlaces: array(response({ placeId: text, label: text, via: { enum: ['ssh', 'hoploom', 'serverctl'] }, destination: text, folder: text, defaultFor: array({ enum: ['r', 'python'] }) }, ['placeId', 'label', 'via', 'destination', 'folder', 'defaultFor'])),
    conventions: response({ outputsGoIn: { const: 'root' }, notesLinksBase: { const: 'root' }, sourceAddressing: text }, ['outputsGoIn', 'notesLinksBase', 'sourceAddressing']),
  }, ['projectId', 'name', 'kind', 'root', 'rootExists', 'notesPath', 'sources', 'remotePlaces', 'conventions']),
  'session.browser.pair': response({ code: text, expiresAt: text }),
  'session.browser.revoke': response({ sessionId: text, revoked: { type: 'boolean' } }),
  'conversation.start': response({ conversation: conversationSummary, turn: conversationTurn }),
  'conversation.send': response({ conversation: conversationSummary, turn: conversationTurn }),
  'conversation.permission': response({ conversation: conversationSummary, turn: conversationTurn }),
  'conversation.stop': response({ conversation: conversationSummary, turn: conversationTurn }),
  'conversation.decide': response({ conversation: conversationSummary, turn: conversationTurn }),
  'conversation.read': response({ archivedAnswer: { type: 'string' }, conversation: conversationSummary, observation: { anyOf: [sessionObservation, { type: 'null' }] }, config: choices, first: integer, turns: array(conversationTurn) }, ['conversation', 'first', 'turns']),
  'conversation.list': response({ conversations: { type: 'array', maxItems: 64, items: conversationSummary } }),
  'conversation.trash': response({ conversation: conversationSummary }),
  'conversation.restore': response({ conversation: conversationSummary }),
  'conversation.delete': response({ conversationId: text, deleted: { const: true } }),
  'conversation.configure': response({ conversation: conversationSummary, observation: { anyOf: [sessionObservation, { type: 'null' }] }, config: choices }),
  'conversation.settings.read': agentSettings,
  'conversation.settings.update': agentSettings,
  'conversation.settings.check': agentSettings,
  'conversation.agents.add': agentSettings,
  'conversation.agents.remove': agentSettings,
  'conversation.code': response({
    mode: { enum: ['generate', 'suggest'] },
    code: { type: 'string' },
    explanation: { type: 'string' },
    suggestions: array(response({ label: text, intent: text, code: text }, ['label', 'intent', 'code'])),
    backend: text,
    backendName: text,
    model: { anyOf: [text, { type: 'null' }] },
    durationMs: integer,
  }, ['mode', 'backend', 'backendName', 'model', 'durationMs']),
  'session.connect': response({ principal: text, label: text, methods: integer, granted: { type: 'boolean' }, added: addedTo }),
  'session.instructions': response({ request: text, prompt: text, command: array(text) }),
  'graph.read': response({
    observationIssues: array(text),
    execution: contract.executionSupportSchema,
    mode: { enum: ['overview', 'node', 'support', 'search'] },
    revision: text,
    paths: response({
      kind: { enum: ['folder', 'managed-workspace'] },
      root: text,
      sources: array(response({ id: text, alias: text, name: text, root: text }, ['id', 'alias', 'name', 'root'])),
    }, ['kind', 'root']),
    truncated: { type: 'boolean' },
    nextCursor: { anyOf: [text, { type: 'null' }] },
    topology: text,
  }, ['mode', 'revision', 'truncated', 'nextCursor', 'topology']),
  'graph.digest': response({
    observationIssues: array(text),
    hasPriorWork: { type: 'boolean' },
    digest: { type: 'string' },
    revision: text,
    tokens: integer,
    openStickyNotes: integer,
    pendingManagedOps: integer,
    notesTotalLines: integer,
  }, ['hasPriorWork', 'digest', 'revision', 'tokens']),
  'notes.propose': obj({ ...noteBranch.properties, effect: { const: 'proposal-only' },
    status: { enum: ['pending', 'decided', 'unknown'] }, decisionId: { anyOf: [text, { type: 'null' }] } }),
  'notes.branches': obj({ review: { anyOf: [noteReview, { type: 'null' }] }, history: array(obj({ ...noteBase, decision: noteDecision })) }),
  'notes.merge': noteDecision,
  'notes.append': response({
    path: text,
    sessionId: text,
    action: { enum: ['created', 'updated', 'appended', 'idempotent'] },
    version: positive,
    revision: integer,
    lines: integer,
    savedToDisk: { type: 'boolean' },
    bufferDirty: { type: 'boolean' },
    replies: array(response({ annotationId: text, version: positive, messageId: text }, ['annotationId', 'version'])),
    warnings: array(text),
    continuity: response({ openStickyNotes: integer, pendingManagedOps: integer, sessionNotesRecorded: { type: 'boolean' } }, ['openStickyNotes', 'pendingManagedOps', 'sessionNotesRecorded']),
  }, ['path', 'sessionId', 'action', 'version', 'lines', 'savedToDisk', 'bufferDirty']),
  'project.tableSnapshot': resourceSchema,
  'project.graph.read': { anyOf: [
    obj({ revision: text, unchanged: { const: true } }),
    response({ revision: text, claimsOnly: { const: true }, claims: array(record),
      review: response({
        columns: array(response({ path: text, column: { type: 'string' }, rows: integer, kind: { enum: ['zero', 'missing'] } }, ['path', 'column', 'rows', 'kind'])),
        irregularTables: array(response({
          path: text,
          expectedColumns: positive,
          irregularRowCount: positive,
          sampleRows: array(response({ row: positive, fields: positive }, ['row', 'fields'])),
        }, ['path', 'expectedColumns', 'irregularRowCount', 'sampleRows'])),
        narrativeConflicts: array(response({
          path: text,
          kind: { enum: ['gap-direction', 'group-inversion'] },
          summary: { type: 'string' },
          excerpt: { type: 'string' },
        }, ['path', 'kind', 'summary', 'excerpt'])),
        scratch: array(text),
      }, ['columns', 'scratch']),
      observationIssues: array(text), filesTruncated: { type: 'boolean' }, truncatedDirs: array(text) }, ['revision', 'claimsOnly', 'claims']),
    response({
    observationIssues: array(text),
    revision: text,
    filesTruncated: { type: 'boolean' },
    truncatedDirs: array(text),
    truncationDetails: array(response({ path: text, reason: { type: 'string', enum: ['directory', 'project', 'depth', 'unreadable'] }, limit: positive }, ['path', 'reason'])),
    turns: array(record),
    turnOrder: array(text),
    files: array(record),
    cells: array(record),
    scriptAst: record,
    notesText: { type: 'string' },
    notesModifiedAt: { anyOf: [{ type: 'number' }, { type: 'null' }] },
    claims: array(record),
    coordinationEvents: array(record),
    coordinationTruncated: { type: 'boolean' },
    sceneSignals: record,
  }, ['revision', 'turns', 'files', 'cells', 'scriptAst', 'notesText', 'notesModifiedAt', 'claims'])] },
  'project.graph.synthesize': response({
    state: { type: 'string', enum: ['idle', 'running', 'ready', 'empty', 'unavailable', 'failed'] },
    fingerprint: { type: 'string' },
    synthesizedFingerprint: { type: ['string', 'null'] },
    synthesizedLanguage: { anyOf: [{ type: 'string', enum: ['en', 'zh-CN'] }, { type: 'null' }] },
    agent: { type: ['string', 'null'] },
    model: { type: ['string', 'null'] },
    updatedAt: { type: ['string', 'null'] },
    error: { type: ['string', 'null'] },
  }, ['state', 'fingerprint', 'synthesizedFingerprint', 'synthesizedLanguage', 'agent', 'model', 'updatedAt', 'error']),
  'protocol.describe': response({ apiVersion: { const: '2.0' }, schemaVersion: { const: 2 }, revision: digest, entries: array(response({ method: text, summary: text })), next: { type: ['string', 'null'] }, complete: { type: 'boolean' }, contract: response({ method: text, inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, definitions: { type: 'object' }, description: text }) }, ['apiVersion', 'schemaVersion', 'revision', 'entries', 'next', 'complete']),
  'capability.list': { ...catalog, properties: { ...catalog.properties, host: contract.cliSchema }, required: [...(catalog.required ?? []), 'host'] },
  'capability.configure': response({ version: positive, enabled: array(text), receipt: response({ changeId: text, author: text, version: positive, enabled: array(text), at: text }) }),
  // Immutable application/provider Skills carry their namespace and both
  // discovery routes, so a caller does not have to infer them from the id.
  'skill.list': array(response({
    id: text, version: text, digest, content: text, owner: text, name: text,
    kind: { const: 'operation' }, mutable: { const: false }, source: text,
    access: obj({ list: { ...array(text), maxItems: 2 }, read: { ...array(text), maxItems: 2 } }, ['list', 'read']),
  }, ['id', 'version', 'digest', 'content', 'owner', 'name', 'kind', 'mutable', 'source', 'access'])),
  'skill.read': response({
    id: text, version: text, digest, content: text, owner: text, name: text,
    kind: { const: 'operation' }, mutable: { const: false }, source: text,
    access: obj({ list: { ...array(text), maxItems: 2 }, read: { ...array(text), maxItems: 2 } }, ['list', 'read']),
  }, ['id', 'version', 'digest', 'content', 'owner', 'name', 'kind', 'mutable', 'source', 'access']),
  // The application's resource view accepts every registered kind and keeps the
  // owner's provenance/coverage as open, bounded payloads.
  'resource.register': resourceSchema, 'resource.list': artifactFacts, 'artifact.check': artifactFacts,
  'resource.write': { anyOf: [
    response({ ok: { const: true }, status: { enum: ['written', 'idempotent'] }, path: text, previousDigest: { anyOf: [digest, { type: 'null' }] }, digest, bytes: integer, changeId: { anyOf: [text, { type: 'null' }] }, receiptId: text }, ['ok', 'status', 'path', 'digest', 'bytes', 'receiptId']),
    response({ ok: { const: false }, status: { const: 'conflict' }, reason: { enum: ['stale_digest', 'unsaved_buffer', 'exists', 'lock_timeout'] }, path: text, expectedDigest: { anyOf: [digest, { type: 'null' }] }, actualDigest: { anyOf: [digest, { type: 'null' }] }, bytes: { anyOf: [integer, { type: 'null' }] }, lastWriter: { anyOf: [text, { type: 'null' }] }, receiptId: text, message: text }, ['ok', 'status', 'reason', 'path', 'receiptId', 'message']),
  ] },
  'resource.read': { ...ownerResponses['resource.read'], properties: { ...ownerResponses['resource.read'].properties, resource: resourceSchema, maxReadBytes: integer } },
  'data.page': { ...ownerResponses['data.page'], properties: { ...ownerResponses['data.page'].properties, resource: resourceSchema, namespace: { type: ['string', 'null'] }, columns: array(response({ name: text, type: { enum: ['string', 'number', 'boolean'] }, nullValues: { type: 'array', items: { type: 'string' }, maxItems: 16 } })), rows: array(contract.rowSchema), openAnnotations: openAnnotationsField } },
  'document.read': { ...ownerResponses['document.read'], properties: { ...ownerResponses['document.read'].properties, openAnnotations: openAnnotationsField } },
  'figure.read': ownerResponses['figure.read']?.properties ? { ...ownerResponses['figure.read'], properties: { ...ownerResponses['figure.read'].properties, openAnnotations: openAnnotationsField } } : ownerResponses['figure.read'],
  'data.plot': { ...ownerResponses['data.plot'], properties: { ...ownerResponses['data.plot'].properties, resource: resourceSchema } },
  'data.compare': resourceSchema,
  'data.diff': response({
    before: text,
    after: text,
    path: text,
    status: text,
    exact: { type: 'boolean' },
    rowsOld: integer,
    rowsNew: integer,
    addedColumns: array(text),
    removedColumns: array(text),
    columnChanges: array(record),
    summaryLine: text,
  }, ['before', 'after', 'path', 'status', 'exact', 'addedColumns', 'removedColumns', 'columnChanges', 'summaryLine']),
  'selection.set': selection,
  'object.read': response({ resource: resourceSchema, observation: { const: 'exported-snapshot' }, value: {} }),
  // Media metadata is spread from the registration, so pages/width/height are only
  // present when they were declared.
  'media.describe': response({ resource: resourceSchema, original: ref, mimeType: ownerSchema('entry-media', 'mimeTypeSchema'), pages: positive, width: { type: 'number' }, height: { type: 'number' }, rendering: { const: 'unobserved' } }, ['resource', 'original', 'mimeType', 'rendering']),
  'workspace.save': contract.workspaceSaveSchema,
  'workspace.restore': contract.workspaceRestoreSchema,
  'observation.snapshot': { anyOf: [observationSnapshot, workspaceRefresh, activityRefresh, partsRefresh] },
  'composition.apply': structuredComposition, 'composition.undo': structuredComposition, 'composition.delete': structuredComposition, 'view.protection.set': structuredComposition,
  'composition.read': composition, 'view.close': composition,
  'project.openFile': response({ document: ownerResponses['document.open'], viewId: text, composition: structuredComposition }),
  'interaction.selection.read': contract.selectionChannelSchema,
  'interaction.selection.set': contract.selectionChannelSchema,
  'evidence.preview': { type: 'object', additionalProperties: true, required: ['digest','files','gaps','bytes'], properties: { digest, files: array({ type: 'object' }), gaps: array({ type: 'string' }), bytes: integer } },
  'evidence.export': response({ destination: text, state: { const: 'complete' }, files: integer, manifestDigest: digest, gaps: array({ type: 'string' }) }),
  'capture.export': response({
    exportId: text,
    destination: text,
    mode: { enum: ['shot', 'replay'] },
    outputs: array(response({
      path: text,
      format: { enum: ['png', 'gif', 'mp4', 'webm'] },
      bytes: integer,
      sha256: digest,
      width: integer,
      height: integer,
      frames: integer,
      durationSeconds: { type: 'number', minimum: 0 },
      warning: text,
    }, ['path', 'format', 'bytes', 'sha256'])),
    manifestPath: text,
    partial: { type: 'boolean' },
    partialReason: text,
  }, ['exportId', 'destination', 'mode', 'outputs', 'manifestPath', 'partial']),
  'visual.session.sync': response({
    synced: { const: true },
    tabId: changeId,
    activeTabs: integer,
    staleAfterMs: integer,
  }, ['synced', 'tabId', 'activeTabs', 'staleAfterMs']),
  'visual.read': response({
    mode: { enum: ['both', 'shot', 'tree', 'scan'] },
    source: { enum: ['live-session', 'headless-render', 'agent-scan-chromium', 'agent-scan-node'] },
    pixelSource: { enum: ['headless-hydrated', 'headless-render', 'agent-scan-chromium', 'agent-scan-pil', 'node-svg', 'none'] },
    capturedAt: text,
    renderMs: integer,
    settled: { type: 'boolean' },
    settledMs: integer,
    partial: { type: 'boolean' },
    partialReason: text,
    imageOmittedReason: text,
    address: response({
      page: { anyOf: [text, { type: 'null' }] },
      workspace: { anyOf: [text, { type: 'null' }] },
      conversationId: { anyOf: [text, { type: 'null' }] },
      panel: { anyOf: [text, { type: 'null' }] },
      replayAt: { anyOf: [integer, { type: 'null' }] },
      chrome: { enum: ['full', 'stage', 'companion'] },
      view: { anyOf: [text, { type: 'null' }] },
      note: { anyOf: [text, { type: 'null' }] },
      lines: { anyOf: [text, { type: 'null' }] },
      hash: text,
    }, ['page', 'workspace', 'conversationId', 'panel', 'replayAt', 'chrome', 'view', 'note', 'lines', 'hash']),
    liveSession: response({
      connected: { type: 'boolean' },
      activeTabs: integer,
      tabId: text,
      visible: { type: 'boolean' },
      observedAt: text,
      ageMs: integer,
      stale: { type: 'boolean' },
      address: record,
      viewport: record,
      theme: record,
      windows: array(record),
    }, ['connected', 'activeTabs']),
    tree: record,
    image: response({
      mimeType: { enum: ['image/webp', 'image/png', 'image/jpeg'] },
      format: { enum: ['webp', 'png', 'jpeg'] },
      width: positive,
      height: positive,
      bytes: integer,
      sha256: digest,
      dataBase64: text,
      fallbackFrom: text,
    }, ['mimeType', 'format', 'width', 'height', 'bytes', 'sha256', 'dataBase64']),
    diagnostics: response({
      browser: text,
      warmHit: { type: 'boolean' },
      pageErrors: array(text),
      consoleErrors: array(text),
      httpErrorsTotal: integer,
    }, ['pageErrors', 'consoleErrors', 'httpErrorsTotal']),
  }, ['mode', 'source', 'capturedAt', 'renderMs', 'settled', 'partial', 'address', 'liveSession']),
  'task.map.read': taskMap, 'task.map.declare': taskMap, 'task.map.present': taskMap, 'task.map.respond': taskMap,
  'requirements.prepare': runSchema, 'action.submit': runSchema, 'action.lookup': runSchema, 'action.observe': runSchema, 'action.retry': runSchema, 'action.cancel': runSchema,
  'action.list': array(runSchema),
  'context.create': contract.contextSchema,
  'context.read': { ...contract.contextSchema, required: [...contract.contextSchema.required, 'responses'] },
  'task.routing.put': { ...routeSchemas.RouteOutput },
  'view.observe': presentationSchemas.VisibilityReceipt,
  'view.observations.read': presentationSchemas.VisibilityReadOutput,
  'workspace.observe': enhancementSchemas.PresentationReadOutput,
  'workspace.enhance': presentationSchemas.CompositionCommit,
  'capability.index': discoverySchemas.IndexOutput,
  'capability.resolve': discoverySchemas.ResolveOutput
};
responses['session.grant'].properties.profile = operations['session.grant'].properties.profile;
export const descriptions = {
  ...extensionDescriptions,
  ...layoutTemplateDescriptions,
  'workspace.observe': 'Assigned presenter only: bounded layout/basis/owner summary/visibility projection. No feedback, full documents or native trace. Reading starts no model or renderer.',
  'workspace.enhance': 'Assigned presenter only: conditional display emphasis/title/plain Agent note using exact current generation, witness and observation. Does not modify business resources, feedback or protection.',
  'capability.index': 'Read a small role-narrowed index of currently authorized, enabled operations and immutable Skill/contract references.',
  'capability.resolve': 'Fetch selected relevant Skills with complete owner contracts, whole objects only. Pages pin catalog/bundle/caller; knownRefs only reuse currently available immutable bodies.', ...base.descriptions,
  'document.read': 'Read the shared acknowledged buffer, including unsaved text and its version.',
  'composition.delete': 'Delete a Studio workspace layout with its views, as closing each would, never the project directory, documents or their unsaved buffers, resources, conversations or running sessions. Requires its observed expectedVersion and a stable changeId. The same request returns its original receipt without deleting a recreated workspace. Layouts holding a protected view, conversation and active-task layouts are refused. The deleted layout and its history remain readable with composition.read and recoverable with composition.undo; it is omitted from active workspace lists. Recreating it uses a conditional composition.apply replacement at its retained version.',
  'document.edit': 'Apply conditional UTF-16 text edits to the shared buffer; keep the returned version.',
  'feedback.submit': 'Teacher browser only: freeze the original draft/anchor, prepare the committed message and retain one original-session delivery. Preserve submissionId across missing acknowledgements; stages are separate durable facts.',
  'feedback.read': 'Original business binding only: fetch one complete frozen feedback object using its original delivery/context and a stable fetchId. relatedDocumentId is a pointer: read its CURRENT version before conditional edit/save and preserve human changes. This owner-served receipt does not prove client return or understanding.',
  'feedback.status': 'Observe original delivery, exact-target fetches and explicitly linked replies. No send, session start or recovery. Keep original identities and unknown outcomes; continuation cursors pin their snapshot.',
  'task.map.read': 'Observe the task map: declared items, vocabulary, next steps, forms, pins and pending suggestions. Reading starts, resumes or reruns nothing.',
  'task.map.declare': 'Agent only: conditionally declare task items, your own kind/state vocabulary (label, tone, optional role) and the next steps you will take. Rho shows next only from this declaration and never infers it.',
  'task.map.present': 'Change a map placement or item card form, its parameters (including a subset) or the focus. Shared by the Agent and people. An Agent change to a pinned target, or within agentFormIntervalMs of its last applied form change, is merged into one pending suggestion instead of applied; Agent changes stay attributed and revertible.',
  'task.map.respond': 'Browser person only: pin or unpin what they see, revert an Agent form change (layout only, never the work), or accept/dismiss a pending suggestion.',
  'capability.configure': 'Persist the selected project plugins with a conditional version and idempotent changeId. This changes routing only; it installs no package, starts no runtime and cancels no work.',
  'skill.list': 'List the application and enabled provider Skills shipped in the selected package. Skills guide discovery but do not grant authorization.',
  'skill.read': 'Read one versioned shipped Skill after checking its digest. A stale digest requires rereading instead of applying cached instructions.',
  'agent.skills.list': 'Person at this machine only: cold-read installed Agent-local and project SKILL.md metadata without starting an Agent or Host. Excluded from narrowed pairing links and external Agent grants.',
  'agent.skills.read': 'Person at this machine only: read one indexed local Agent or project SKILL.md body within maxReadBytes. Excluded from narrowed pairing links and external Agent grants.',
  'action.submit': 'Execute the explicitly selected project R script snapshot and requirements. Persist operationId before delivery; identical retries retain the original Core identity. Output directory is the first R argument, followed by explicit args or frozen resource paths. Artifact paths are output-relative; completion is run-directory-relative, returned as plan.completion, so an inventory can remain beside immutable producer artifacts.',
  'binding.activity.append': 'Registered native adapter only: retain original CLI tool and artifact-ready observations. This does not execute, validate, or present artifacts.',
  'task.routing.put': 'Control plane only: conditionally assign one task and business binding to this project without starting a native session.',
  'conversation.start': 'Person at this machine only: start a conversation with the selected Claude Code or Codex Agent in this project. Rho selects the Agent plugin backend, attaches this project\'s MCP grant and records the message before sending it. Without backend or config, the person\'s saved Agent and settings are used and recorded with the conversation. A repeated changeId with the same text returns the original conversation and starts nothing. With continue, the message continues an Agent session listed by agent.sessions.list (one started in a terminal, an editor or the Agent\'s own app) through that same session, or through a copy of it with copy; a session another live window holds open is refused unless copied.',
  'conversation.send': 'Person at this machine only: send the next message to a conversation started in Rho. A continuationOf links a new message to the latest confirmed Agent turn-limit stop; the original request is not resent. Refused while the previous message is being answered. A repeated changeId with the same input returns the original message.',
  'conversation.decide': 'Person at this machine only: say to use an answer, or that it needs changes and why. The decision holds for the file versions that message kept when it was given and says nothing of later versions. Optional basis on accepted decisions separates verified (checks passed) from understood (mechanism/reasoning endorsed); optional falsifier records what would change the person\'s mind. Accepting does not prove unrecorded understanding. A new decision supersedes the one before; none is removed. Refused while the Agent is still answering.',
  'conversation.stop': 'Person at this machine only: ask the original Agent to stop answering one message. ACP cancellation is confirmed by the original prompt response; a lost connection keeps the outcome unknown. Legacy CLI conversations confirm process exit. Steps already taken stay done.',
  'conversation.permission': 'Person at this machine only: record an offered choice for a pending Agent permission request. The original request identity is retained; repeated identical choices do not respond twice.',
  'conversation.configure': 'Person at this machine only: change one setting the Agent offers (model, effort, mode…) for the next messages of a conversation started in Rho. An open session changes now; otherwise the choice is applied when the session next opens. Refused while a message is being answered.',
  'conversation.list': 'Person at this machine only: list the conversations started in Rho in this project, or those in its trash, with each one\'s Agent, last model, choices and reported usage. Reading starts nothing.',
  'conversation.trash': 'Person at this machine only: move a conversation that is not being answered to the trash. It is kept whole and not continued until restored; an idle connection to its Agent ends.',
  'conversation.restore': 'Person at this machine only: return a conversation from the trash to the project\'s conversations, within the project\'s conversation limit.',
  'console.run': 'Person at this machine only: run a typed command with their shell in the project folder (or a folder inside it). The same changeId returns the same record and never runs the command twice. Returns once it has started; read its output with console.output.',
  'console.list': 'The commands run from the Console, newest first, with how each ended as Rho observed it: an exit code or signal, a requested stop, still continuing outside Rho, or unknown.',
  'console.events': 'Who ran each Console command and when, newest first, for the timeline: the folder, how it ended and its first line. No output.',
  'console.output': 'One bounded page of what a Console command printed. Output past the kept size is counted in a note, not silently dropped.',
  'console.stop': 'Person at this machine only: ask a running Console command and the processes it started to stop; they are killed after a short grace period.',
  'console.terminal.open': 'Start a shell on a pseudo-terminal in the project folder (or a folder inside it), at the size given; the person and Agents may both use it. It lives while Rho runs; a project keeps a few at once. Not available on Windows yet.',
  'console.terminal.list': 'The open terminals in this project, with who opened each, who else last typed there, each one\'s size, how much it has printed and whether its shell has ended.',
  'console.terminal.commands': 'The commands run in the project\'s terminals, newest first from offset, as their shell (zsh, bash, fish, sh, dash or ksh93) marked them: who typed each (the person, an Agent or both), the folder, the exit status and the start of what it printed. Kept across restarts of Rho.',
  'console.terminal.output': 'All a terminal command printed that is kept, in pages from a character offset: its start and its end, with a gap where the middle was not kept, and the last full screens a program drew in it.',
  'console.terminal.screen': 'What a terminal shows now as text: its last lines, the cursor and whether a full-screen program has the screen. Given after (the offset a write returned) and waitMs, it first waits for the output past it to come and stop.',
  'console.terminal.read': 'Person at this machine only, for the page that draws it: the bytes a terminal printed after an offset, in base64, waiting up to waitMs when there is nothing new. Bytes older than the kept scrollback are counted in dropped.',
  'console.terminal.write': 'Send typed text to the terminal\'s shell, as if typed there (a command ends with \\r). The person sees it; an Agent\'s input is recorded as its activity. Returns the offset printed so far.',
  'console.terminal.resize': 'Person at this machine only: tell the terminal how many columns and rows are shown.',
  'console.terminal.close': 'Hang up the terminal\'s shell, as closing a terminal window does. An Agent closes only the terminals it opened.',
  'kernel.run': 'Run a cell of R or Python in a live session of that language: the project\'s own, where an Agent\'s cells run, unless notebook names a notebook, whose sessions are its own (each Notebook on a person\'s workspace has one). What one cell defines stays for the next in that session. Starts the session when none is live, on this machine or at a place on one of the person\'s servers (place, or where kernel.places says that language runs next); pass expectedPlaceAt from the selected server entry’s at field in kernel.places to refuse a changed target. To share live variables, check kernel.read and match the existing notebook, language and place. When a saved local checkpoint is waiting for that language and notebook, its values and attached packages or module aliases are restored before the cell runs unless the person passes restore: false. interpreter names the program a session on this machine starts with, in a folder of the project such as .venv/bin/python; the project keeps it for that language\'s later sessions, and each cell records the program and version that ran it. replaces names an ended cell of the same notebook and language: within the same session a notebook shows the new cell in its place, with the earlier runs under it. If the session has ended, the new run stands in its new session at its actual time and the old session keeps its cells. The same changeId from the same caller returns the same cell and never runs it twice. waitMs waits for the cell to end.',
  'skills.list': 'The project\'s skills: how work is done here (the methods the person chose, the conventions they keep, the traps its work ran into), each a SKILL.md in .claude/skills that every Agent here reads, with what it is for and its newest change. Read before analysing.',
  'skills.read': 'One project skill\'s text and its changes, newest first: who made each, why, from what (cells, conversations, files) and the lines it added and removed, and what changed outside Rho since.',
  'skills.change': 'Record in a project skill when the person corrects a method or says how they work, or a failure\'s cause and fix are found: a new skill, a new text with a one-sentence reason and evidence, or its removal. Record how to work, never results. Made on the version read; the same changeId never writes twice.',
  'skills.undo': 'Put a project skill back as it was before its newest change, while the file is still as that change left it. The undo is a change of its own.',
  'skills.review': 'Person at this machine only: record an explicit review and acknowledgement of a project skill\'s current version without modifying SKILL.md. Any unrecorded outside edit is captured first; later edits leave the new version unreviewed.',
  'kernel.places': 'Where live sessions run: this machine and the places named on the person\'s remote servers (a server, a folder there and the setup lines run before a session, such as module load), where each language\'s next session starts, and the files copied from them into the project.',
  'kernel.place.set': 'Name a place on a remote server for live sessions (reached through Hoploom or SSH, with a folder and setup lines), change or remove one, or choose where R or Python starts next. Follow the server\'s own skill (kernel.servers) for its folder and setup.',
  'kernel.place.check': 'Connect to a place on a server and report its system, machine, the folder after its setup lines, and R and Python there. Runs the place\'s setup lines; starts no session.',
  'kernel.session.resources': 'Local browser or operator only. Sample the process and Slurm resources of a connected remote session without starting a session or running a cell.',
  'kernel.place.connection': 'Local browser or operator only. Open, renew or close the read-only Hoploom connection for Files. Supply the current place timestamp from kernel.places.',
  'kernel.place.list': 'The files in a folder within a place\'s folder on its server, folders first, with sizes and times. Paths leading out of the place\'s folder, links among them, are refused.',
  'kernel.place.copy': 'Copy one file within a place\'s folder on its server into the project under remote/<place>/, with its size, time and digest, so it can be opened here. Large files stay on the server.',
  'kernel.servers': 'The remote servers the person manages with Hoploom, read from its registry now (no server is connected to), and the skills bound to each: how that server is used, its modules, data and limits.',
  'kernel.server.skill': 'One skill bound to a server, as its file reads now: how that server is used. Read it before naming a place there or running work on it.',
  'kernel.read': 'The live and ended sessions, their cells (oldest first: code, purpose, who ran it, what it printed, its plots and how it ended), each session\'s variables and any checkpoint it restored from, and the saved checkpoints waiting to restore. Reading never starts a session.',
  'kernel.events': 'Who ran each cell of the live sessions and when, newest first, for the timeline: its language and place, how it ended and its purpose or first line. No code or output.',
  'kernel.inspect': 'One value of a live session (the project\'s own unless notebook names a notebook), as its session describes it: what kind of thing it is (a table, a model, a vector, a list, a function or a value), short facts, and one page of its rows, elements or parts, each part with the code that reaches it. Never starts a session or waits for a cell. Set snapshot to accept a cached preview, completed drawing or summary during a busy cell when a live fork is unavailable. Check afterCell and runningCell. A reading that takes too long is interrupted.',
  'kernel.complete': 'The names a live session offers after a line being typed (the project\'s own session unless notebook names a notebook): its values and the names of its packages, the parts of a value after $ or a dot, a table\'s columns in quotes, a call\'s arguments, files. line is the line up to the cursor; from is where the name being completed starts in it. A value named before $ or a dot is read; a call is never run. Never starts a session or waits for a cell: while a cell runs or waits the answer is busy. One that takes too long is interrupted.',
  'kernel.plot': 'One plot a cell kept, as PNG bytes.',
  'figure.read': 'Read layers, mark rows and selections from a cell plot, a saved file (page counts from one) or a PNG with a matching .rho.json row map. A grouped region can contain several row marks.',
  'figure.select': 'Keeps a set of a figure\'s marks with a note, shown highlighted in the plot; the plot and its data do not change.',
  'kernel.interrupt': 'Interrupt one cell: a running cell stops and its session and values stay; a waiting cell is not run. A cell that has ended is returned unchanged.',
  'kernel.checkpoint': 'Save serializable values and package or module information for an idle R or Python session. Records the reason for each skipped value. Restore is scoped to the notebook, language and place. The same changeId from the same caller returns the original checkpoint while retained. A replaced or discarded checkpoint returns not_found with its original ID and leaves the current save unchanged. Use forkTo and a changeId to seed an unused notebook at the same place from a live session or fromCheckpointId. Source cells and values stay separate. Only the person at this machine discards a saved checkpoint (discard: true).',
  'kernel.start': 'Person at this machine only: start an R or Python session without a cell (the project\'s own unless notebook names a notebook), where the place names, else where the project runs that language, restoring a checkpoint at that same place unless restore: false asks for a clean session. A live session is returned as it is; one that is stopping is waited for first. An Agent\'s first cell starts its session.',
  'kernel.stop': 'Person at this machine only: end one live session. When idle, its serializable values are saved to a scoped checkpoint unless save: false; a running cell ends with an error and waiting cells are not run. A session that has ended is returned unchanged.',
  'conversation.delete': 'Person at this machine only: delete Rho\'s record of a conversation in the trash. The Agent\'s own session files are not touched. Repeating the request that started it is then refused.',
  'conversation.settings.read': 'Person at this machine only: read the Agent and settings chosen for new conversations and what each Agent last offered. Reading starts nothing.',
  'conversation.settings.update': 'Person at this machine only: choose the Agent and its settings for new conversations, among the values that Agent last offered, and whether a model describes the files a message writes. A stale expectedVersion is refused.',
  'conversation.settings.check': 'Person at this machine only: start the chosen Agent in this project to read the settings it offers, then remove that session and end the process. No message is sent; one check per Agent runs at a time.',
  'conversation.agents.add': 'Person at this machine only: add an ACP Agent for new conversations in every project, given its program (on PATH or a path) and arguments, such as ["hermes", "acp"]. Rho starts it once in this project to read what it offers, then removes that session and ends the process; no message is sent. It is kept only when it answered. Adding the same command again checks it again.',
  'conversation.agents.remove': 'Person at this machine only: remove an added ACP Agent from the Agents new conversations can use. Its conversations stay and continue with the command they started with.',
  'conversation.code': 'Person at this machine only: generate runnable R or Python code from a natural-language intent, or propose concrete next-step analysis suggestions grounded in the notebook\'s live session variables and recent cells. Uses the person\'s configured Agent in a bounded, read-only, zero-tool one-shot turn; never runs code or modifies files.',
  'session.connect': 'Person at this machine only: give Claude Code or Codex running outside Rho access to this project, then add Rho\'s MCP server with that Agent\'s own `mcp add` (Claude Code: for this project folder; Codex: in its user configuration). A grant whose connection still reaches this service is kept, so a connected session keeps working; a new grant the Agent refuses is removed. No message is sent and no Agent session starts.',
  'session.instructions': 'Person at this machine or operator only: read a prompt for the person\'s own MCP client to connect itself to this existing project. Returns local launcher paths, never credential contents. Reading or copying grants no access, edits no client configuration and starts no runtime.',
  'conversation.read': 'Read a conversation started in Rho: the person\'s messages, the Agent\'s visible text and tool steps, and how each message ended. With turnId and fullAnswer, read the verified separate copy requested with keepAnswer when a message exceeded its preview. Supply turnId for one turn or afterVersion to accept a changed suffix. A missing suffix history returns a normal page. Reading starts and resumes nothing.',
  'project.work.read': 'Person at this machine only: read linked Agent sessions, retained native activity identities, current referenced files and the shared notes document. Source cursors and resource versions remain independent. Does not start an Agent, collector or Host.',
  'project.tableSnapshot': 'Person at this machine only. Open an exact saved CSV or TSV file as a separate lexical table snapshot. The original file, declaration and producer evidence are unchanged.',
  'observation.snapshot': 'Read the full project by default. Select parts or use after with a knownCatalogDigest to cover all visible changes since a cursor. A gap requires the full project. With knownCatalogDigest, a matching catalog can be reused (refresh=workspace). Also supply activityAfter to accept an activity-only update when the retained interval contains only document reads. Set includeHost to check the Host on such an update. Omit both after a gap.',
  'project.graph.read': 'Person at this machine only: read the unified server-computed work graph projection (optionally claimsOnly, unchanged for a matching knownRevision, or knownTurns for ordered reuse by content digest with only unmatched turns in order) across Rho conversations, external sessions, live/persisted Notebook cells, terminal commands, static R/Python script AST lineage and the shared notes claim ledger in one request. Starts no Agent, kernel or Host.',
  'project.graph.synthesize': 'Person at this machine or operator only: check statusOnly or schedule an asynchronous background sub-agent to distill completed project work into the causal Inquiry Web and branch notes in graph-notes.json without creating a foreground chat workspace or touching raw records.',
  'graph.read': 'Read the project\'s layered work graph across Rho conversations, external Claude Code/Codex/ACP sessions, Notebook cells, terminal commands, static script lineage and project-notes.md claims: overview (lines, flows, stale claims, open to-dos), node (drill-down with cursor pagination), support (backward multi-hop provenance and staleness attribution for a claimId or path), or search (Chinese/English/symbol BM25 + substring index). Starts no runtime.',
  'graph.digest': 'Read the bounded cold `<rho_work_state_digest>` orientation summary for this project (active work lines, open sticky notes, unconfirmed managed operations, derived-table cohort subset warnings, and multi-workbook manifests). Starts no runtime.',
  'notes.propose': 'Submit a branch of saved project-notes.md without editing it. Use version, revision and diskDigest (baseDigest) from document.open, one-based nonblank line replacements and optional captured sources. Use the same changeId only for the identical proposal.',
  'notes.branches': 'Read pending Project notes branches, conflicts and past decisions. Use the preview digest for notes.merge. A blocked review can be dismissed with a reason.',
  'notes.merge': 'Decide the current notes review with preview, changeId and reason. Independent lines combine automatically. For each conflict send a choice with line and branchId, current: true or a custom replacement in text. To leave the notes unchanged and close the review use dismiss: true. Check the returned save status.',
  'notes.append': 'Update your own session in project-notes.md without a full read. Omit sessionId. By default replace your generated section, preserving later notes. Use mode="extend" with a new title and body to add a subsection without restating earlier work. Use a fresh changeId per update and reuse it only for an exact retry. Optional replies are preflighted and partial completion is reported.',
  'resource.register': 'Declare scoped existing bytes and their type/schema at the supplied digest. This read and registration starts no runtime.',
  'resource.write': 'Conditionally replace or append a project file using an expected SHA-256 digest (or "none" for new files), guarded by an atomic cross-process file lock and open editor unsaved-buffer checks. Version mismatches refuse without partial writes and record a durable conflict receipt observable in the work graph.',
  'project.remove': 'Person at this machine or operator only: take a project off Rho\'s list. Its folder, its files and the records Rho keeps in it are not touched, and opening the folder again lists it as it was. Rho leaves nothing of its own running in a folder it no longer lists: while an Agent answers there, or a live session, terminal or command of the person runs there, the request is refused with their counts, and with stop: true each is stopped by its owner\'s own stop, as the person\'s, before the project is removed; an Agent\'s idle connection to the project ends with it. No file of the project is read, so one whose folder is gone from disk is removed too. Managed runs belong to Core and are not stopped.',
  'project.reveal': 'Person at this machine only: reveal a listed project\'s folder in the operating system file manager (Finder on macOS, File Explorer on Windows, default file manager on Linux). Starts no runtime and accepts only an existing projectId.',
  'project.restore': 'Person at this machine or operator only: list a project removed during this run of the service again, as it was, with the access each tab had to it. It starts nothing; what was stopped stays stopped.',
  'project.runs': 'Report what this project has run and what it is running: one bounded summary per operation with its execution state, accepted time, author kind, the artifact paths its plan declared, whether each of those files is on disk now, whether the producer wrote a completion inventory, and the recorded integrity and domain states. A declaration, a file on disk and a verified artifact are separate facts. It carries no request body, no code and no output text, and starts nothing.',
  'protocol.validate': 'Check one operation body against its versioned schema without executing it: the same checks the server applies, reported with the edit each problem needs. Use it before a write whose shape is uncertain; it changes nothing and starts nothing.',
  'project.doctor': 'Report whether this project can actually do work right now: Core binary, Rscript, write access to the project and state folders, plugin selection, Host socket and unfinished runs. Each check carries the next action when it does not pass. It starts no Host and changes nothing.',
  'project.entries': 'Browsers can request overview=true without a path to list visible files across up to 48 folders and 5 levels, stopping at 4000 files. The total then counts returned files and truncated marks partial results. Otherwise list one level of a folder in this project: ordinary files and folders, bounded and confined to that folder, excluding owner state. At the project root, attached external source folders appear as @<sourceId> entries alongside projectRoot and sources metadata, and descend like any other folder. Listing reads no file contents and starts no runtime.',
  'project.paths': 'Read the canonical path map for this project without starting any runtime: working root directory (where generated scripts, results, Notebook sessions and project-notes.md belong), project kind (folder vs managed-workspace), attached external source folders (@<sourceId> aliases, real disk roots and availability status), configured remote compute places, and addressing conventions.',
  'project.openFile': 'Open one text file from the selected project as a document and place it in the person\'s own layout in one conditional step, so a person can see and edit their own source files without an Agent. Accepts a project-relative path or the @<sourceId>/<path> reference the listing returns; it executes nothing.',
  'requirements.check': 'Probe only the explicitly declared R packages with bounded base R; no Core Host or project script starts.',
  'data.compare': 'Join two explicit table versions using declared keys, namespaces, fields and join policy. Scientific comparability remains the project responsibility.',
  'data.diff': 'Pure read-only comparison of two CSV/TSV files in the project (row counts, key retention, zero-collapse, sign flips, and distribution shifts) without writing derived files.',
  'object.read': 'Read a bounded exported JSON object snapshot, not live R memory.',
  'artifact.check': 'Verify the selected completion inventory and file bytes only; domain check reports remain project resources.',
  'action.export': 'Write one run as ordinary files in a new project folder (default exports/<operationId>): the script that ran, from the run\'s own record; each declared output as the run left it; and provenance.json with PROVENANCE.md, saying where each file came from and what was checked. A declared file that was not written, or no longer matches the inventory the run wrote, is named and left out. When the script has unsaved changes, unsaved must be "include" or "leave". Runs nothing and never writes into an existing folder.',
  'capture.export': 'Person at this machine only: capture the current Rho screen (PNG) or replay a recorded conversation (GIF, MP4, WebM or PNG) strictly read-only into a new project folder under exports/captures/<exportId> with a redacted capture-manifest.json. Starts no R/Python session or Core Host and never overwrites an existing export folder.',
  'visual.read': 'Read-only Agent Visual Lens: inspect the Rho WebUI as a compact Shadow-DOM/iframe visual tree and/or screenshot, OR call mode="scan" (preset: delta|integrity|gallery|empathy) to receive a zero-chrome, high-density Agent Visual Contact Sheet with [A1..D4] fiducials, S0->S1 baseline visual diff, mechanical figure-integrity badges, unrolled table strips and K-set read-only locks (dual-track Chromium + zero-browser Pillow/Node fallback). Never starts Core Hosts, kernels or Agents.',
  'visual.session.sync': 'Person at this machine only: sync the active browser tab\'s current deep-link address, viewport, theme and compact visual tree into server memory so external Agents can observe what the person currently sees.',
  'annotation.update': 'Conditionally update a sticky note thread: resolve or reopen it, pin or unpin its card, record a handoff to an Agent, or edit your own message.',
  'annotation.delete': 'Remove a sticky note thread from the workspace. A person in the browser may remove any sticky note; an Agent may remove only an un-replied sticky note it authored itself.',
  'workspace.preview.set': 'Declare an explicit, auto-expiring Studio preview (an upcoming view tab, a planned table column, or pending row disposition tags) without modifying underlying files or data.',
  'workspace.preview.clear': 'Clear one or all declared Studio intent previews owned by this principal.',
  'context.read': 'Read an explicit versioned context package. Receipt establishes a tool fetch, not proactive delivery to a conversation.',
  'binding.open': 'Bind this external session to the authenticated project scope. Conversation stays in Claude Code.'
};
// The published artifact is content-addressed, so its bytes must not move when a
// description is added or an operation is inserted. Sorting both derived maps keeps
// the artifact a function of the contract rather than of editing order.
const orderedDescriptions = Object.fromEntries(Object.entries(descriptions).sort(([a], [b]) => a.localeCompare(b)));
export const errorKinds = base.errorKinds;
export const errorSchema = base.definitions.error;
export const errorEnvelope = obj({ apiVersion: { const: '2.0' }, ok: { const: false }, error: errorSchema });
export const responseEnvelope = (method: string) => obj({ apiVersion: { const: '2.0' }, ok: { const: true }, value: responses[method] });
export const conversationDeltaSchema = obj({
  type: { const: 'conversation.delta' }, baseVersion: integer, structureRevision: integer, seq: integer, ...project, conversationId: changeId, turnId: changeId, index: integer,
  offset: integer, text: { type: 'string' }, at: text, id: { type: 'string' },
}, ['type', 'projectId', 'conversationId', 'turnId', 'index', 'offset', 'text', 'at']);
export const protocol = { ...base, conversationDeltaSchema, apiVersion: '2.0', schemaVersion: 2, transport: 'HTTP JSON POST /api/v2/{operation}; GET /api/v2/events', eventTypes: [...new Set([...base.eventTypes, 'project.sources.changed', 'project.files.changed', 'notes.changed', 'capability.changed', 'view.closed', 'interaction.selection.changed', 'annotation.changed', 'preview.changed', 'context.changed', 'workspace.restored', 'task.routing.changed', 'binding.native.changed', 'feedback.changed', 'task.map.changed', 'operation.observed', 'activity.changed', 'resource.changed', 'conversation.changed', 'conversation.delta', 'console.changed', 'kernel.changed', 'figure.changed', 'skills.changed'])], operations, responses, descriptions: orderedDescriptions, definitions, errorEnvelope, status: 'One versioned contract. Retained operations stay observable through the current API; requests this contract does not accept receive a typed refusal rather than a second dialect.' };

checkDefinitions(Object.keys(operations), protocol.eventTypes);
