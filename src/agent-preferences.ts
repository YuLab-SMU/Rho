import path from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';

// Rho holds user messages and their original identities. The selected Agent plugin
// owns the connection, native session and protocol. Reads never start a driver.
// A new Claude Code session opens in Manual mode unless the person's Claude settings name another.
// Rho prefers Auto ("Claude handles permission decisions") on official Anthropic endpoints with
// default settings, and falls back to Accept edits on custom third-party gateways (where Anthropic's
// Auto-Mode safety classifier is unavailable) or when Claude settings explicitly configure dontAsk.
const OFFICIAL_ANTHROPIC_BASE_RE = /^https:\/\/api\.anthropic\.com(?::443)?(?:\/.*)?$/i;

function readClaudeSettingsHints(
  cwd?: string,
  env: NodeJS.ProcessEnv = process.env,
): { defaultMode: string | null; baseUrl: string | null } {
  const home = env.HOME || homedir();
  const candidates = [
    ...(cwd ? [path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json')] : []),
    path.join(home, '.claude', 'settings.json'),
  ];
  let defaultMode: string | null = null;
  let baseUrl: string | null = null;
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (defaultMode === null) {
        const mode = parsed?.permissions?.defaultMode;
        if (typeof mode === 'string' && mode.trim()) defaultMode = mode.trim();
      }
      if (baseUrl === null) {
        const url = parsed?.env?.ANTHROPIC_BASE_URL;
        if (typeof url === 'string' && url.trim()) baseUrl = url.trim();
      }
      if (defaultMode !== null && baseUrl !== null) break;
    } catch {
      // Missing or unreadable settings file; continue checking lower-precedence files.
    }
  }
  return { defaultMode, baseUrl };
}

export function resolveClaudePreferred(
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
): Record<string, { value: string | boolean; replaces: Array<string | boolean>; fallback?: string | boolean }> {
  const env = options.env ?? process.env;
  const override = env.RHO_CLAUDE_PREFERRED_MODE?.trim();
  if (override) {
    return override === 'none' ? {} : { mode: { value: override, replaces: ['default'], fallback: 'acceptEdits' } };
  }
  const hints = readClaudeSettingsHints(options.cwd, env);
  const configuredDefault = hints.defaultMode;
  if (configuredDefault === 'bypassPermissions') return {};
  const baseUrl = (env.ANTHROPIC_BASE_URL ?? '').trim() || hints.baseUrl || '';
  if (baseUrl && !OFFICIAL_ANTHROPIC_BASE_RE.test(baseUrl)) {
    return { mode: { value: 'acceptEdits', replaces: ['default'] } };
  }
  if (configuredDefault === 'dontAsk' || configuredDefault === 'acceptEdits') {
    return { mode: { value: 'acceptEdits', replaces: ['default'] } };
  }
  return { mode: { value: 'auto', replaces: ['default'], fallback: 'acceptEdits' } };
}

export type DescribePolicy = 'live' | 'on-turn-settle' | 'facts-only';
const DESCRIBE_POLICIES = new Set<DescribePolicy>(['live', 'on-turn-settle', 'facts-only']);

export function resolveDescribePolicy(options: {
  settings?: { enabled?: boolean; policy?: DescribePolicy };
  env?: NodeJS.ProcessEnv;
  hasLiveBrowser?: boolean;
  hasUiContext?: boolean;
  customTimings?: boolean;
}): DescribePolicy {
  const envPolicy = options.env?.RHO_DESCRIBE_POLICY?.trim() as DescribePolicy | undefined;
  if (envPolicy && DESCRIBE_POLICIES.has(envPolicy)) return envPolicy;
  if (options.settings?.enabled === false) return 'facts-only';
  if (options.settings?.policy && DESCRIBE_POLICIES.has(options.settings.policy)) return options.settings.policy;
  if (!options.customTimings && options.hasLiveBrowser === false && !options.hasUiContext) return 'facts-only';
  if (!options.customTimings) return 'on-turn-settle';
  return 'live';
}
