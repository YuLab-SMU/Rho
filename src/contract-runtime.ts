import { Ajv, type ValidateFunction } from 'ajv';
import { operations, responses, errorEnvelope, protocol } from './protocol.js';
import type { RhoInput, RhoMethod, RhoOutput } from './contracts/contract.generated.js';
import { isNativeTime } from './native-time.js';

// The one place an untrusted value becomes a typed value.
//
// Ajv compiles exactly the published JSON Schema, so the type predicate below is
// backed by the runtime check that just ran: a caller may not invent a return type
// (`call<T>`), and a request body is `unknown` until this function accepts it. Every
// other boundary — HTTP handling, the Node client, the browser client, dynamic
// discovery — goes through these functions instead of casting.
export const contractAjv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
contractAjv.addFormat('date-time', { type: 'string', validate: isNativeTime });

type Compiled<M extends RhoMethod> = { input: ValidateFunction<RhoInput<M>>; output: ValidateFunction<RhoOutput<M>> };
const compiled = new Map<string, Compiled<RhoMethod>>();

function compilers<M extends RhoMethod>(method: M): Compiled<M> {
  const existing = compiled.get(method);
  if (existing) return existing as Compiled<M>;
  const entry = { input: contractAjv.compile<RhoInput<M>>(operations[method]), output: contractAjv.compile<RhoOutput<M>>(responses[method]) };
  compiled.set(method, entry as unknown as Compiled<RhoMethod>);
  return entry;
}

export type ContractProblem = { path: string; keyword: string; message: string; fix: string };

export type SchemaError = {
  instancePath?: string;
  schemaPath?: string;
  keyword?: string;
  params?: Record<string, unknown>;
  message?: string;
};

// A schema path is not advice. Turn the common shapes of refusal into the edit the
// caller should make, so fixing a request does not require reading the JSON Schema.
export function fixFor(error: SchemaError): string {
  const field = String(error.instancePath ?? '').replace(/^\//, '').split('/').filter(Boolean).join('.') || 'the request';
  const at = (error.params ?? {}) as Record<string, unknown>;
  switch (error.keyword) {
    case 'required': return `Add "${at.missingProperty}"; ${field === 'the request' ? 'the request' : field} requires it.`;
    case 'dependencies': return `Adding "${at.property}" also requires "${at.missingProperty}".`;
    case 'enum': return `Use one of: ${((at.allowedValues ?? []) as unknown[]).join(', ')}.`;
    case 'const': return `This value must be ${JSON.stringify(at.allowedValue)}.`;
    case 'additionalProperties': return `Remove "${at.additionalProperty}"; it is not part of this body.`;
    case 'pattern': return `"${field}" must match ${String(at.pattern)}.`;
    case 'type': return `"${field}" must be ${String(at.type)}.`;
    case 'minItems':
      if (field === 'weights' || field.endsWith('.weights')) {
        return `"${field}" needs at least ${String(at.limit)} item(s). A split presentation requires at least 2 child nodes and 2 weights; for a single-child group, omit "presentation" or place the split node directly as rootId.`;
      }
      return `"${field}" must contain at least ${String(at.limit)} item(s).`;
    case 'maxItems': return `"${field}" must contain at most ${String(at.limit)} item(s).`;
    case 'minLength': return `"${field}" must be at least ${String(at.limit)} character(s) long.`;
    case 'maxLength': return `"${field}" must be at most ${String(at.limit)} character(s) long.`;
    case 'minimum': return `"${field}" must be >= ${String(at.limit)}.`;
    case 'exclusiveMinimum': return `"${field}" must be > ${String(at.limit)}.`;
    case 'maximum': return `"${field}" must be <= ${String(at.limit)}.`;
    case 'oneOf': return `"${field}" must match exactly one accepted shape; each variant may need different fields.`;
    default: return error.message ?? 'The request does not match the schema.';
  }
}

const unionBranchPattern = /^(.*\/(?:oneOf|anyOf))\/(\d+)(\/.*)?$/;
const directDiscriminatorPattern = /^\/properties\/[^/]+\/(?:const|enum)$/;

// In discriminated `oneOf` / `anyOf` schemas (e.g. GroupPresentation `tabs` vs `split`,
// CompositionNode `group` vs `view`, CompositionOperation `op`), Ajv evaluates every branch
// in declaration order and emits `additionalProperties` / `required` noise from branches whose
// discriminator (`mode`, `kind`, `op`) did not even match. Drop those non-matching sibling
// branches whenever another branch matched its discriminator and produced a real constraint error.
function filterDiscriminatedUnionErrors(errors: readonly SchemaError[]): SchemaError[] {
  if (errors.length <= 1) return [...errors];
  const rejected = new Map<string, { unionPrefix: string; basePath: string; branches: Set<string> }>();
  for (const error of errors) {
    if (error.keyword !== 'const') continue;
    const match = unionBranchPattern.exec(error.schemaPath ?? '');
    if (!match || !directDiscriminatorPattern.test(match[3] ?? '')) continue;
    const unionPrefix = match[1]!, branch = match[2]!;
    const instancePath = error.instancePath ?? '';
    const lastSlash = instancePath.lastIndexOf('/');
    if (lastSlash < 0) continue;
    const basePath = instancePath.slice(0, lastSlash);
    const key = `${basePath}\0${unionPrefix}`;
    let entry = rejected.get(key);
    if (!entry) { entry = { unionPrefix, basePath, branches: new Set() }; rejected.set(key, entry); }
    entry.branches.add(branch);
  }
  if (!rejected.size) return [...errors];

  const drop = new Set<SchemaError>();
  const withinBase = (candidatePath: string, basePath: string) =>
    basePath === '' ? true : candidatePath === basePath || candidatePath.startsWith(basePath + '/');

  for (const { unionPrefix, basePath, branches } of rejected.values()) {
    const branchError = (e: SchemaError) => {
      if (!withinBase(e.instancePath ?? '', basePath)) return false;
      const m = unionBranchPattern.exec(e.schemaPath ?? '');
      return !!m && m[1] === unionPrefix && branches.has(m[2]!);
    };
    const wrapperError = (e: SchemaError) =>
      (e.keyword === 'oneOf' || e.keyword === 'anyOf') && (e.instancePath ?? '') === basePath && (e.schemaPath ?? '') === unionPrefix;
    const hasMatchingBranchError = errors.some(e =>
      withinBase(e.instancePath ?? '', basePath) && !branchError(e) && !wrapperError(e));
    if (!hasMatchingBranchError) continue;
    for (const e of errors) {
      if (branchError(e) || wrapperError(e)) drop.add(e);
    }
  }
  const kept = errors.filter(e => !drop.has(e));
  return kept.length ? kept : [...errors];
}

export function explainSchema(errors: readonly SchemaError[] | null | undefined): ContractProblem[] {
  const filtered = filterDiscriminatedUnionErrors(errors ?? []);
  // Concrete leaf constraints ahead of generic union wrappers so problems[0] names the real fix.
  const ranked = [...filtered].sort((a, b) => {
    const aWrap = a.keyword === 'oneOf' || a.keyword === 'anyOf' ? 1 : 0;
    const bWrap = b.keyword === 'oneOf' || b.keyword === 'anyOf' ? 1 : 0;
    return aWrap - bWrap;
  });
  return ranked.slice(0, 8).map(error => ({ path: error.instancePath || '/', keyword: error.keyword ?? 'schema', message: error.message ?? '', fix: fixFor(error) }));
}

export type Validation<M extends RhoMethod> = { ok: true; value: RhoInput<M> } | { ok: false; problems: ContractProblem[] };
export type ResponseValidation<M extends RhoMethod> = { ok: true; value: RhoOutput<M> } | { ok: false; problems: ContractProblem[] };

// `value is RhoInput<M>` is what makes the rest of the code typed: after this call the
// handler receives the operation's input, not a bag of fields.
export function validateRequest<M extends RhoMethod>(method: M, value: unknown): value is RhoInput<M> {
  return compilers(method).input(value);
}
export function readRequest<M extends RhoMethod>(method: M, value: unknown): Validation<M> {
  const validator = compilers(method).input;
  return validator(value) ? { ok: true, value } : { ok: false, problems: explainSchema(validator.errors) };
}
export function validateResponse<M extends RhoMethod>(method: M, value: unknown): value is RhoOutput<M> {
  return compilers(method).output(value);
}
export function readResponse<M extends RhoMethod>(method: M, value: unknown): ResponseValidation<M> {
  const validator = compilers(method).output;
  return validator(value) ? { ok: true, value } : { ok: false, problems: explainSchema(validator.errors) };
}

export const isRhoMethod = (value: string): value is RhoMethod => Object.hasOwn(operations, value);
export const requestProblems = <M extends RhoMethod>(method: M) => explainSchema(compilers(method).input.errors);
export const responseProblems = <M extends RhoMethod>(method: M) => explainSchema(compilers(method).output.errors);

const errorValidator = contractAjv.compile(errorEnvelope);
const eventValidator = contractAjv.compile({ anyOf: [protocol.conversationDeltaSchema,
  { type: 'object', additionalProperties: true, required: protocol.definitions.event.required,
    properties: { ...protocol.definitions.event.properties, type: { enum: protocol.eventTypes.filter(name => name !== 'conversation.delta') } } }] });
export function validateErrorEnvelope(value: unknown): boolean { return errorValidator(value); }
export function validateEvent(value: unknown): boolean { return eventValidator(value); }
export const errorProblems = () => explainSchema(errorValidator.errors);
export const eventProblems = () => explainSchema(eventValidator.errors);
