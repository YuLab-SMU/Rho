// Service-level declarative workspace layout template schemas (`rho.workspace-template/1`).
// Pure schema definitions with no runtime dependencies.

const id = { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' };
const nodeId = { type: 'string', pattern: '^[A-Za-z0-9._:@-]{1,128}$' };
const pluginId = { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,95}$' };
const sha = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const shortText = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const array = (items: unknown, extra: Record<string, unknown> = {}) => ({ type: 'array', items, ...extra });

const presentationSchema = object({
  mode: { enum: ['tabs', 'split'] },
  axis: { enum: ['horizontal', 'vertical'] },
  weights: array({ type: 'number', exclusiveMinimum: 0, maximum: 100 }, { minItems: 1, maxItems: 64 }),
}, ['mode']);

export const templateNodeSchema = object({
  id: nodeId,
  kind: { enum: ['group', 'view'] },
  children: array(nodeId, { maxItems: 64 }),
  presentation: presentationSchema,
  component: shortText(96),
  version: shortText(32),
  props: { type: 'object', additionalProperties: true },
}, ['id', 'kind']);

const pluginRefSchema = object({
  id: pluginId,
  title: shortText(80),
  source: shortText(512),
  marketUrl: shortText(512),
}, ['id']);

const defaultsSchema = object({
  sidePanel: { enum: ['agent', 'notes', 'none'] },
  themePreset: { enum: ['ink', 'sage', 'warm-paper', 'graphite', 'obsidian'] },
  themeMode: { enum: ['system', 'light', 'dark'] },
  studioMode: { enum: ['split', 'time'] },
}, []);

export const templateInputSchema = object({
  format: { const: 'rho.workspace-template/1' },
  id,
  name: shortText(80),
  description: shortText(400),
  version: shortText(32),
  author: shortText(80),
  tags: array(shortText(32), { maxItems: 12 }),
  clonedFrom: object({ id, version: shortText(32) }, ['id']),
  recipe: { type: 'string', maxLength: 16384 },
  recommendedPlugins: array(pluginRefSchema, { maxItems: 16 }),
  defaults: defaultsSchema,
  rootId: nodeId,
  nodes: array(templateNodeSchema, { minItems: 1, maxItems: 64 }),
}, ['format', 'id', 'name', 'description', 'rootId', 'nodes']);

const marketOriginSchema = object({
  id: shortText(64),
  title: shortText(120),
  url: shortText(1024),
  digest: sha,
});

export const templateResponseSchema = {
  type: 'object',
  properties: {
    ...templateInputSchema.properties,
    source: { enum: ['shipped', 'user', 'market'] },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
    market: marketOriginSchema,
  },
  required: ['format', 'id', 'name', 'description', 'source', 'rootId', 'nodes'],
  additionalProperties: true,
};

const revision = { type: 'integer', minimum: 1 };
const marketSchema = object({
  id: shortText(64),
  url: shortText(1024),
  title: shortText(120),
  revision,
  digest: sha,
  fetchedAt: { type: 'string' },
  checkedAt: { type: 'string' },
  error: { type: ['string', 'null'] },
  templates: array(templateResponseSchema),
});

const marketChangeSchema = {
  ...object({ action: { enum: ['add', 'refresh', 'remove'] }, url: shortText(1024), id: shortText(64), expectedRevision: revision }, ['action']),
  oneOf: [
    object({ action: { const: 'add' }, url: shortText(1024) }),
    object({ action: { enum: ['refresh', 'remove'] }, id: shortText(64), expectedRevision: revision }),
  ],
};

const projectIdField = { projectId: shortText(1024) };

const manageSchema = {
  ...object({
    ...projectIdField,
    action: { enum: ['save', 'clone', 'delete', 'setDefault', 'export', 'import'] },
    template: templateInputSchema,
    overwrite: { type: 'boolean' },
    sourceId: shortText(160),
    newId: id,
    name: shortText(80),
    id: shortText(160),
    defaultTemplateId: shortText(160),
    autoApplyDefault: { type: 'boolean' },
    raw: { type: 'string', minLength: 2, maxLength: 65536 },
  }, ['action']),
  oneOf: [
    object({ ...projectIdField, action: { const: 'save' }, template: templateInputSchema, overwrite: { type: 'boolean' } }, ['action', 'template']),
    object({ ...projectIdField, action: { const: 'clone' }, sourceId: shortText(160), newId: id, name: shortText(80) }, ['action', 'sourceId']),
    object({ ...projectIdField, action: { const: 'delete' }, id }, ['action', 'id']),
    object({ ...projectIdField, action: { const: 'setDefault' }, defaultTemplateId: shortText(160), autoApplyDefault: { type: 'boolean' } }, ['action', 'defaultTemplateId']),
    object({ ...projectIdField, action: { const: 'export' }, id: shortText(160) }, ['action', 'id']),
    object({ ...projectIdField, action: { const: 'import' }, raw: { type: 'string', minLength: 2, maxLength: 65536 }, newId: id, overwrite: { type: 'boolean' } }, ['action', 'raw']),
  ],
};

export const layoutTemplateOperations = {
  'layout.template.list': object({ ...projectIdField, includeMarkets: { type: 'boolean' } }, []),
  'layout.template.manage': manageSchema,
  'layout.template.market': marketChangeSchema,
};

export const layoutTemplateResponses = {
  'layout.template.list': object({
    defaultTemplateId: { type: 'string' },
    autoApplyDefault: { type: 'boolean' },
    templates: array(templateResponseSchema),
    markets: array(marketSchema),
    limits: { type: 'object', additionalProperties: true },
  }),
  'layout.template.manage': {
    type: 'object',
    properties: {
      action: { type: 'string' },
      template: templateResponseSchema,
      recipe: { type: 'string' },
      json: { type: 'string' },
      deletedId: { type: 'string' },
      defaultTemplateId: { type: 'string' },
      autoApplyDefault: { type: 'boolean' },
    },
    required: ['action'],
    additionalProperties: true,
  },
  'layout.template.market': object({ markets: array(marketSchema) }),
};

export const layoutTemplateDescriptions = {
  'layout.template.list': 'List built-in starter workspace layouts, personal saved templates, retained community layout galleries, and the configured default workspace layout. Reading makes no network requests and starts no runtime.',
  'layout.template.manage': 'Save, clone, export (JSON + RECIPE.md), import, delete, or set the default Studio workspace layout template. Templates are purely declarative JSON with no executable code or project file bindings. Shipped templates are read-only; clone before editing. Changing the default or deleting personal templates belongs to the local person/operator.',
  'layout.template.market': 'Local person/operator: add an HTTPS community layout gallery index, refresh it explicitly, or remove its source. Failed refresh retains the last valid index. Listing never fetches remote URLs.',
};
