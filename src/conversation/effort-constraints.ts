import path from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import type { ConfigOption } from '@rho-workspace/plugin-agent/conversation';
import type { Backend, Choices, LearnedEffortConstraint } from '../conversation-types.js';

const KNOWN_EFFORT_VALUES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const KNOWN_EFFORT_SET = new Set<string>(KNOWN_EFFORT_VALUES);
const FALLBACK_PREFERENCE = ['high', 'medium', 'low', 'xhigh', 'minimal', 'none', 'max'] as const;

export interface ParsedEffortError {
  rejected: string[];
  allowed?: string[];
}

export interface ClaudeCapabilityHints {
  capabilities: Map<string, Set<string>>;
  defaultEffort: string | null;
  modelAliases: Partial<Record<'default' | 'opus' | 'sonnet' | 'haiku', string>>;
}

export function normalizeModelKey(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let clean = raw.trim();
  if (!clean) return null;
  // Strip display suffixes like "westlakehpc/deepseek-v4.1-flash[1m] (opus)" -> "westlakehpc/deepseek-v4.1-flash[1m]"
  const parenAlias = /^([^\s()]+)\s+\((?:opus|sonnet|haiku|default)\)$/i.exec(clean);
  if (parenAlias) clean = parenAlias[1]!;
  // Strip context-window tags like "[1m]", "[200k]", "-1m"
  clean = clean.replace(/\[\d+[km]\]$/i, '').trim().toLowerCase();
  return clean || null;
}

export function parseClaudeModelCapabilities(raw: string | null | undefined): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  if (!raw || typeof raw !== 'string') return map;
  for (const entry of raw.split(';')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = normalizeModelKey(trimmed.slice(0, eq));
    if (!key) continue;
    const caps = new Set<string>();
    for (const token of trimmed.slice(eq + 1).split(',')) {
      const cap = token.trim().toLowerCase();
      if (cap) caps.add(cap);
    }
    map.set(key, caps);
  }
  return map;
}

/**
 * Reads non-secret Claude model capability & default-effort hints from env and Claude settings files.
 * Never reads or returns API keys, tokens, or URLs.
 */
export function readClaudeCapabilityHints(
  cwd?: string,
  env: NodeJS.ProcessEnv = process.env,
): ClaudeCapabilityHints {
  const home = env.HOME || homedir();
  const files = [
    ...(cwd ? [path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json')] : []),
    path.join(home, '.claude', 'settings.json'),
  ];

  let capString = typeof env.CLAUDE_CODE_MODEL_CAPABILITIES === 'string' && env.CLAUDE_CODE_MODEL_CAPABILITIES.trim()
    ? env.CLAUDE_CODE_MODEL_CAPABILITIES
    : '';
  let defaultEffort: string | null = typeof env.CLAUDE_CODE_EFFORT_LEVEL === 'string' && env.CLAUDE_CODE_EFFORT_LEVEL.trim()
    ? env.CLAUDE_CODE_EFFORT_LEVEL.trim().toLowerCase()
    : null;
  const aliases: ClaudeCapabilityHints['modelAliases'] = {
    ...(env.ANTHROPIC_DEFAULT_OPUS_MODEL?.trim() ? { opus: env.ANTHROPIC_DEFAULT_OPUS_MODEL.trim() } : {}),
    ...(env.ANTHROPIC_DEFAULT_SONNET_MODEL?.trim() ? { sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL.trim() } : {}),
    ...(env.ANTHROPIC_DEFAULT_HAIKU_MODEL?.trim() ? { haiku: env.ANTHROPIC_DEFAULT_HAIKU_MODEL.trim() } : {}),
    ...(env.ANTHROPIC_MODEL?.trim() ? { default: env.ANTHROPIC_MODEL.trim() } : {}),
  };

  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      const fileEnv = parsed?.env && typeof parsed.env === 'object' ? parsed.env : null;
      if (!capString && typeof fileEnv?.CLAUDE_CODE_MODEL_CAPABILITIES === 'string' && fileEnv.CLAUDE_CODE_MODEL_CAPABILITIES.trim()) {
        capString = fileEnv.CLAUDE_CODE_MODEL_CAPABILITIES;
      }
      if (defaultEffort === null && typeof parsed?.effortLevel === 'string' && parsed.effortLevel.trim()) {
        defaultEffort = parsed.effortLevel.trim().toLowerCase();
      }
      if (!aliases.default && typeof parsed?.model === 'string' && parsed.model.trim()) {
        aliases.default = parsed.model.trim();
      }
      if (!aliases.opus && typeof fileEnv?.ANTHROPIC_DEFAULT_OPUS_MODEL === 'string' && fileEnv.ANTHROPIC_DEFAULT_OPUS_MODEL.trim()) {
        aliases.opus = fileEnv.ANTHROPIC_DEFAULT_OPUS_MODEL.trim();
      }
      if (!aliases.sonnet && typeof fileEnv?.ANTHROPIC_DEFAULT_SONNET_MODEL === 'string' && fileEnv.ANTHROPIC_DEFAULT_SONNET_MODEL.trim()) {
        aliases.sonnet = fileEnv.ANTHROPIC_DEFAULT_SONNET_MODEL.trim();
      }
      if (!aliases.haiku && typeof fileEnv?.ANTHROPIC_DEFAULT_HAIKU_MODEL === 'string' && fileEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL.trim()) {
        aliases.haiku = fileEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL.trim();
      }
    } catch {
      // Missing or unreadable settings file; continue checking lower-precedence files.
    }
  }

  return {
    capabilities: parseClaudeModelCapabilities(capString),
    defaultEffort,
    modelAliases: aliases,
  };
}

export function resolveEffectiveModelKey(
  options: readonly ConfigOption[] | undefined,
  chosenModel?: string | null,
  hints?: ClaudeCapabilityHints,
): string | null {
  const modelOpt = options?.find(o => o.category === 'model' && o.type === 'select');
  const rawValue = (typeof chosenModel === 'string' && chosenModel.trim())
    ? chosenModel.trim()
    : (typeof modelOpt?.current === 'string' && modelOpt.current.trim())
      ? modelOpt.current.trim()
      : null;

  if (rawValue && modelOpt?.values) {
    const entry = modelOpt.values.find(v => v.value === rawValue);
    if (entry?.name) {
      const fromDisplay = /^([^\s()]+)\s+\((?:opus|sonnet|haiku|default)\)$/i.exec(entry.name.trim());
      if (fromDisplay) return normalizeModelKey(fromDisplay[1]);
    }
  }

  const aliasKey = normalizeModelKey(rawValue);
  if (aliasKey && (aliasKey === 'opus' || aliasKey === 'sonnet' || aliasKey === 'haiku' || aliasKey === 'default')) {
    const mapped = hints?.modelAliases[aliasKey] ?? hints?.modelAliases.default;
    if (mapped) return normalizeModelKey(mapped);
  }
  if (!rawValue && hints?.modelAliases.default) {
    return normalizeModelKey(hints.modelAliases.default);
  }
  return aliasKey;
}

export function staticAllowedEffortsForModel(
  modelKey: string | null,
  capabilities: ReadonlyMap<string, ReadonlySet<string>>,
): string[] | null {
  if (!modelKey || capabilities.size === 0) return null;
  const caps = capabilities.get(modelKey);
  if (!caps) return null;
  const allowed: string[] = [];
  if (caps.has('effort')) allowed.push('low', 'medium', 'high');
  if (caps.has('xhigh_effort')) allowed.push('xhigh');
  if (caps.has('max_effort')) allowed.push('max');
  return allowed;
}

/**
 * Parses upstream API / gateway validation errors that reject a reasoning/effort value
 * and optionally name the exact allowed enum values (e.g. Pydantic literal_error, OpenAI/gateway 400).
 */
export function parseEffortValidationError(text: string | null | undefined): ParsedEffortError | null {
  if (!text || typeof text !== 'string') return null;
  // Require clear mention of an effort / reasoning_effort field so unrelated 400s never match.
  if (!/(?:\beffort\b|reasoning_effort|reasoning\.effort|thought_level)/i.test(text)) return null;

  const allowedSet = new Set<string>();
  const rejectedSet = new Set<string>();

  const extractEnumFrom = (fragment: string) => {
    for (const m of fragment.matchAll(/['"`]([a-z_]+)['"`]/gi)) {
      const val = m[1]!.toLowerCase();
      if (KNOWN_EFFORT_SET.has(val)) allowedSet.add(val);
    }
  };

  // 1. Pydantic / FastAPI / JSON schema allowlist patterns:
  //    "Input should be 'none', 'minimal', 'low', 'medium', 'high' or 'xhigh'"
  //    "expected": "'none', 'minimal', 'low', 'medium', 'high' or 'xhigh'"
  //    "must be one of: low, medium, high" / "supported values: ..."
  const allowPatterns = [
    /Input should be\s+([^"\n}]+)/i,
    /'expected'\s*:\s*"([^"]+)"/i,
    /"expected"\s*:\s*"([^"]+)"/i,
    /(?:must be one of|expected one of|allowed values|supported values|valid values|valid effort levels?)\s*(?:are|is|:)?\s*([^\n.;}]+)/i,
  ];
  for (const re of allowPatterns) {
    const m = re.exec(text);
    if (m?.[1]) extractEnumFrom(m[1]);
  }
  // Also handle unquoted comma-separated words after "must be one of:" if no quoted tokens matched
  if (allowedSet.size === 0) {
    const bare = /(?:must be one of|allowed values|supported values)\s*(?:are|is|:)?\s*\[?([a-z,\s'"`-]+)\]?/i.exec(text);
    if (bare?.[1]) {
      for (const word of bare[1].split(/[\s,|/]+/)) {
        const clean = word.replace(/^['"`\[]+|['"`\].,;:]+$/g, '').toLowerCase();
        if (KNOWN_EFFORT_SET.has(clean)) allowedSet.add(clean);
      }
    }
  }

  // 2. Rejected input patterns:
  //    'input': 'max'  /  "input": "max"  /  unsupported effort 'max'  /  invalid effort value "max"
  const rejectPatterns = [
    /['"]input['"]\s*:\s*['"]([a-z_]+)['"]/gi,
    /(?:unsupported|invalid|unknown|disallowed)\s+(?:reasoning[_.\s])?effort(?:\s+(?:level|value))?\s*[:=]?\s*['"`]?([a-z_]+)['"`]?/gi,
    /effort\s*['"`]([a-z_]+)['"`]\s+is\s+(?:not\s+supported|invalid|unsupported)/gi,
  ];
  for (const re of rejectPatterns) {
    for (const m of text.matchAll(re)) {
      const val = m[1]!.toLowerCase();
      if (KNOWN_EFFORT_SET.has(val)) rejectedSet.add(val);
    }
  }

  if (allowedSet.size === 0 && rejectedSet.size === 0) return null;
  return {
    rejected: [...rejectedSet],
    ...(allowedSet.size > 0 ? { allowed: [...allowedSet] } : {}),
  };
}

export function constraintKey(backend: Backend | string, modelKey: string): string {
  return `${backend}::${modelKey}`;
}

export function mergeLearnedEffortConstraint(
  existing: LearnedEffortConstraint | undefined,
  parsed: ParsedEffortError,
  activeEffort: string | null | undefined,
  at: string,
): LearnedEffortConstraint {
  const rejected = new Set<string>((existing?.rejected ?? []).map(v => v.toLowerCase()));
  for (const r of parsed.rejected) rejected.add(r.toLowerCase());
  // If the session's active UI effort triggered a gateway/CLI translation that was rejected
  // (e.g. UI showed "xhigh" -> CLI/gateway emitted rejected "max"), mark that active choice
  // rejected too so retrying with the same UI choice cannot loop on the exact same 400.
  const active = typeof activeEffort === 'string' ? activeEffort.trim().toLowerCase() : '';
  if (active && active !== 'default' && KNOWN_EFFORT_SET.has(active)) {
    rejected.add(active);
  }

  let allowed: string[] | undefined = existing?.allowed ? [...existing.allowed] : undefined;
  if (parsed.allowed?.length) {
    const incoming = new Set(parsed.allowed.map(v => v.toLowerCase()));
    allowed = allowed
      ? allowed.filter(v => incoming.has(v.toLowerCase()))
      : [...incoming];
  }
  if (allowed) {
    allowed = allowed.filter(v => !rejected.has(v.toLowerCase()));
  }

  return {
    ...(allowed && allowed.length > 0 ? { allowed } : {}),
    ...(rejected.size > 0 ? { rejected: [...rejected] } : {}),
    updatedAt: at,
  };
}

export function pickSafeEffortFallback(allowedValues: readonly string[]): string | null {
  const set = new Set(allowedValues.map(v => v.toLowerCase()));
  for (const candidate of FALLBACK_PREFERENCE) {
    if (set.has(candidate)) return candidate;
  }
  return allowedValues.find(v => v !== 'default') ?? allowedValues[0] ?? null;
}

export interface EffortFilterContext {
  backend: Backend | string;
  chosenModel?: string | null;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  claudeHints?: ClaudeCapabilityHints;
  learnedConstraints?: Readonly<Record<string, LearnedEffortConstraint>>;
}

export interface ResolvedEffortPolicy {
  modelKey: string | null;
  allowedConcrete: string[] | null;
  disallowedConcrete: string[];
  defaultEffortDisallowed: boolean;
  safeFallback: string | null;
}

export function resolveEffortPolicy(
  options: readonly ConfigOption[] | undefined,
  ctx: EffortFilterContext,
): ResolvedEffortPolicy {
  const hints = ctx.backend === 'claude-acp'
    ? (ctx.claudeHints ?? readClaudeCapabilityHints(ctx.cwd, ctx.env))
    : undefined;
  const modelKey = resolveEffectiveModelKey(options, ctx.chosenModel, hints);
  const effortOpt = options?.find(o => o.category === 'thought_level' && o.type === 'select');
  const offeredConcrete = (effortOpt?.values ?? [])
    .map(v => v.value)
    .filter(v => v !== 'default');

  const staticAllowed = ctx.backend === 'claude-acp' && hints
    ? staticAllowedEffortsForModel(modelKey, hints.capabilities)
    : null;
  const learned = modelKey ? ctx.learnedConstraints?.[constraintKey(ctx.backend, modelKey)] : undefined;

  if (!staticAllowed && !learned) {
    return {
      modelKey,
      allowedConcrete: null,
      disallowedConcrete: [],
      defaultEffortDisallowed: false,
      safeFallback: null,
    };
  }

  const rejectedSet = new Set((learned?.rejected ?? []).map(v => v.toLowerCase()));
  const staticSet = staticAllowed ? new Set(staticAllowed.map(v => v.toLowerCase())) : null;
  const learnedAllowedSet = learned?.allowed?.length
    ? new Set(learned.allowed.map(v => v.toLowerCase()))
    : null;

  const isAllowed = (val: string): boolean => {
    const low = val.toLowerCase();
    if (rejectedSet.has(low)) return false;
    if (staticSet && !staticSet.has(low)) return false;
    if (learnedAllowedSet && !learnedAllowedSet.has(low)) return false;
    return true;
  };

  const universe = offeredConcrete.length > 0 ? offeredConcrete : [...KNOWN_EFFORT_VALUES];
  const allowedConcrete = universe.filter(isAllowed);
  const disallowedConcrete = [...new Set([
    ...universe.filter(v => !isAllowed(v)),
    ...rejectedSet,
  ])];

  const defaultEff = hints?.defaultEffort;
  const defaultEffortDisallowed = Boolean(defaultEff && !isAllowed(defaultEff));
  const safeFallback = pickSafeEffortFallback(allowedConcrete);

  return {
    modelKey,
    allowedConcrete,
    disallowedConcrete,
    defaultEffortDisallowed,
    safeFallback,
  };
}

/**
 * Filters the `effort` ConfigOption in `options` so the UI only displays values supported by
 * both the model's declared capabilities and any learned server validation rules.
 */
export function filterEffortOptionsForModel(
  options: readonly ConfigOption[],
  ctx: EffortFilterContext,
): ConfigOption[] {
  const effortIdx = options.findIndex(o => o.category === 'thought_level' && o.type === 'select');
  if (effortIdx < 0) return [...options];
  const policy = resolveEffortPolicy(options, ctx);
  if (policy.allowedConcrete === null) return [...options];

  const effortOpt = options[effortIdx]!;
  const allowedSet = new Set(policy.allowedConcrete.map(v => v.toLowerCase()));
  const filteredValues = (effortOpt.values ?? []).filter(v => {
    if (v.value === 'default') {
      return !policy.defaultEffortDisallowed && policy.allowedConcrete!.length > 0;
    }
    return allowedSet.has(v.value.toLowerCase());
  });

  if (filteredValues.length === 0) {
    return options.filter((_, idx) => idx !== effortIdx);
  }

  const currentValid = typeof effortOpt.current === 'string' && filteredValues.some(v => v.value === effortOpt.current);
  const nextCurrent = currentValid ? effortOpt.current : (policy.safeFallback ?? filteredValues[0]!.value);

  const unchanged =
    filteredValues.length === (effortOpt.values?.length ?? 0)
    && nextCurrent === effortOpt.current;
  if (unchanged) return [...options];

  return options.map((opt, idx) => idx !== effortIdx ? opt : {
    ...opt,
    current: nextCurrent,
    values: filteredValues,
  });
}

export function modelOptionId(options: readonly ConfigOption[] | undefined): string {
  return options?.find(o => o.category === 'model' && o.type === 'select')?.id ?? 'model';
}

export function effortOptionId(options: readonly ConfigOption[] | undefined): string {
  return options?.find(o => o.category === 'thought_level' && o.type === 'select')?.id ?? 'effort';
}

export function isEffortAllowed(value: string, policy: ResolvedEffortPolicy): boolean {
  if (policy.allowedConcrete === null) return true;
  const low = value.trim().toLowerCase();
  if (low === 'default') return !policy.defaultEffortDisallowed && policy.allowedConcrete.length > 0;
  return policy.allowedConcrete.some(v => v.toLowerCase() === low);
}

/**
 * Drops any stale effort choice that is no longer permitted by the model's filtered options
 * so UI controls fall back cleanly to the filtered safe default.
 */
export function sanitizeConfigForEffortOptions(
  config: Choices | undefined,
  filteredOptions: readonly ConfigOption[] | undefined,
): Choices {
  if (!config || !filteredOptions?.length) return config ?? {};
  const effortOpt = filteredOptions.find(o => o.category === 'thought_level' && o.type === 'select');
  if (!effortOpt || !(effortOpt.id in config)) return config;
  const val = config[effortOpt.id];
  if (typeof val === 'string' && (effortOpt.values ?? []).some(v => v.value === val)) return config;
  const next: Choices = { ...config };
  delete next[effortOpt.id];
  return next;
}

/**
 * Computes an automatic `preferred.effort` step-down for new ACP sessions whenever the Agent's
 * global default effort would be rejected on the active model (without mutating user config files).
 */
export function preferredEffortForSession(
  options: readonly ConfigOption[] | undefined,
  ctx: EffortFilterContext & { userEffort?: string | boolean },
): { value: string; replaces: string[] } | null {
  if (ctx.userEffort !== undefined) return null;
  const policy = resolveEffortPolicy(options, ctx);
  if (!policy.safeFallback || policy.disallowedConcrete.length === 0) return null;
  const replaces = [...new Set([
    ...policy.disallowedConcrete,
    ...(policy.defaultEffortDisallowed ? ['default'] : []),
  ])];
  if (replaces.length === 0) return null;
  return { value: policy.safeFallback, replaces };
}

export interface DriverEffortPlan {
  effortId: string;
  policy: ResolvedEffortPolicy;
  preferred: Record<string, { value: string; replaces: string[] }> | null;
  config: Choices | undefined;
  steppedConfig: boolean;
}

/**
 * Resolves both pre-flight `preferred` step-down (for fresh ACP sessions) and safe `config`
 * overrides (when an explicit choice or a resumed session's effort is known to be disallowed).
 */
export function resolveDriverEffortPlan(
  options: readonly ConfigOption[] | undefined,
  ctx: Omit<EffortFilterContext, 'chosenModel'> & { config?: Choices; resumed?: boolean },
): DriverEffortPlan {
  const modelId = modelOptionId(options);
  const effortId = effortOptionId(options);
  const chosenModel = typeof ctx.config?.[modelId] === 'string' ? ctx.config[modelId] as string : undefined;
  const filterCtx: EffortFilterContext = {
    backend: ctx.backend,
    chosenModel,
    env: ctx.env,
    cwd: ctx.cwd,
    claudeHints: ctx.claudeHints,
    learnedConstraints: ctx.learnedConstraints,
  };
  const policy = resolveEffortPolicy(options, filterCtx);
  if (!policy.safeFallback || policy.allowedConcrete === null) {
    return { effortId, policy, preferred: null, config: ctx.config, steppedConfig: false };
  }

  const userEffort = ctx.config?.[effortId];
  if (typeof userEffort === 'string') {
    if (!isEffortAllowed(userEffort, policy)) {
      return {
        effortId,
        policy,
        preferred: null,
        config: { ...ctx.config, [effortId]: policy.safeFallback },
        steppedConfig: true,
      };
    }
    return { effortId, policy, preferred: null, config: ctx.config, steppedConfig: false };
  }

  if (ctx.resumed) {
    const effortOpt = options?.find(o => o.category === 'thought_level' && o.type === 'select');
    const current = typeof effortOpt?.current === 'string' ? effortOpt.current : null;
    const offersFallback = Boolean(effortOpt?.values?.some(v => v.value === policy.safeFallback));
    if (effortOpt && offersFallback && current && !isEffortAllowed(current, policy)) {
      return {
        effortId,
        policy,
        preferred: null,
        config: { ...ctx.config, [effortId]: policy.safeFallback },
        steppedConfig: false,
      };
    }
  }

  const pref = preferredEffortForSession(options, { ...filterCtx, userEffort });
  return {
    effortId,
    policy,
    preferred: pref ? { [effortId]: pref } : null,
    config: ctx.config,
    steppedConfig: false,
  };
}
