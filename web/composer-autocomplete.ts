import { uiText } from './i18n/messages.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';

export type LocalSkillItem = RhoOutput<'agent.skills.list'>['skills'][number];
export type ObservedAcpCommand = NonNullable<NonNullable<RhoOutput<'conversation.read'>['observation']>['commands']>['items'][number];

export type TargetAgentFamily = 'codex' | 'claude-code' | 'antigravity' | 'opencode' | 'other';

export interface ComposerTrigger {
  sigil: '/' | '$';
  query: string;
  from: number;
  to: number;
}

export interface ComposerSuggestion {
  key: string;
  bareName: string;
  kind: 'skill' | 'command';
  /** Token displayed in the popover and inserted on selection, adapted to the active Agent. */
  insertText: string;
  displayToken: string;
  description: string;
  hint?: string;
  sourceLabel: string;
  scope: 'live' | 'project' | 'user' | 'rho';
  nativeToAgent: boolean;
  agents: string[];
  system?: boolean;
}

export function targetAgentFromBackend(input: {
  backend?: string | null;
  client?: string | null;
  producer?: string | null;
}): TargetAgentFamily {
  const b = (input.backend ?? '').toLowerCase();
  const c = (input.client ?? '').toLowerCase();
  const p = (input.producer ?? '').toLowerCase();
  if (b === 'codex-acp' || c === 'codex' || p === 'codex') return 'codex';
  if (b === 'claude-acp' || b === 'claude-cli' || c === 'claude-code' || p === 'claude-code') return 'claude-code';
  if (b === 'acp:antigravity' || p === 'antigravity') return 'antigravity';
  if (b === 'acp:opencode' || p === 'opencode') return 'opencode';
  return 'other';
}

export function skillSyntaxForAgent(target: TargetAgentFamily): '$' | '/' {
  return target === 'codex' ? '$' : '/';
}

export function formatSkillToken(name: string, target: TargetAgentFamily, kind: 'skill' | 'command' = 'skill'): string {
  const bare = name.replace(/^[$\/]+/, '').trim();
  if (!bare) return '';
  if (kind === 'command') return '/' + bare;
  return skillSyntaxForAgent(target) + bare;
}

/**
 * Detect an active `/` or `$` completion trigger at the caret position.
 * Only activates at start of input or after whitespace / CJK punctuation so file paths
 * (`data/counts.csv`), URLs (`https://...`), and currency amounts (`$100`) never trigger.
 */
export function detectComposerTrigger(value: string, caret: number): ComposerTrigger | null {
  if (caret < 1 || caret > value.length) return null;
  const before = value.slice(0, caret);
  const match = before.match(/(?:^|[\s([{\u3000-\u303F\uFF00-\uFFEF])([/$])([^\s/$]*)$/);
  if (!match) return null;
  const sigil = match[1] as '/' | '$';
  const query = match[2] ?? '';
  // Never open for numbers like `$100` or `$0.05`.
  if (sigil === '$' && /^\d/.test(query)) return null;
  const from = caret - query.length - 1;
  return { sigil, query, from, to: caret };
}

export function applyComposerInsert(
  value: string,
  caret: number,
  insertText: string,
  trigger: ComposerTrigger | null,
): { nextValue: string; nextCaret: number } {
  const token = insertText.endsWith(' ') ? insertText : insertText + ' ';
  if (trigger) {
    const before = value.slice(0, trigger.from);
    const after = value.slice(trigger.to);
    const tail = after.startsWith(' ') ? after.slice(1) : after;
    const nextValue = before + token + tail;
    return { nextValue, nextCaret: before.length + token.length };
  }
  const safeCaret = Math.max(0, Math.min(caret, value.length));
  const before = value.slice(0, safeCaret);
  const after = value.slice(safeCaret);
  const needsLeadingSpace = before.length > 0 && !/[\s([{\u3000-\u303F\uFF00-\uFFEF]$/.test(before);
  const prefix = needsLeadingSpace ? ' ' : '';
  const tail = after.startsWith(' ') ? after.slice(1) : after;
  const nextValue = before + prefix + token + tail;
  return { nextValue, nextCaret: before.length + prefix.length + token.length };
}

const agentDisplayNames: Record<string, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  get agents() { return uiText("Shared (.agents)"); },
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  workbuddy: 'WorkBuddy',
};

export function localAgentLabel(agent: string): string {
  return agentDisplayNames[agent] ?? agent;
}

function isSkillNativeToAgent(agents: readonly string[], scope: 'project' | 'user', target: TargetAgentFamily): boolean {
  if (scope === 'project') return true;
  if (agents.includes('agents')) return true;
  if (target === 'codex') return agents.includes('codex');
  if (target === 'claude-code') return agents.includes('claude-code');
  if (target === 'antigravity') return agents.includes('antigravity');
  if (target === 'opencode') return agents.includes('opencode') || agents.includes('claude-code');
  return true;
}

function summarizeSources(skill: LocalSkillItem): string {
  if (skill.scope === 'project') return uiText("Project");
  if (skill.system) return uiText("Codex built-in");
  const labels = skill.agents.map(a => a === 'agents' ? uiText("Shared") : localAgentLabel(a));
  if (labels.length <= 2) return labels.join(' · ');
  return `${labels[0]} +${labels.length - 1}`;
}

export interface BuildSuggestionsInput {
  targetAgent: TargetAgentFamily;
  observedCommands?: readonly ObservedAcpCommand[] | null;
  localSkills?: readonly LocalSkillItem[] | null;
  operationSkills?: ReadonlyArray<{ id: string; name?: string; description?: string; intent?: string; owner?: string }>;
  query: string;
  sigil?: '/' | '$' | null;
  limit?: number;
}

export function buildComposerSuggestions(input: BuildSuggestionsInput): { items: ComposerSuggestion[]; total: number } {
  const { targetAgent, observedCommands = [], localSkills = [], operationSkills = [], query, sigil = null, limit = 60 } = input;
  const byKey = new Map<string, ComposerSuggestion>();
  const localByLower = new Map<string, LocalSkillItem>();

  for (const skill of localSkills ?? []) {
    localByLower.set(skill.name.toLowerCase(), skill);
  }

  // 1. Live ACP session commands/skills (highest fidelity when a session is connected).
  for (const cmd of observedCommands ?? []) {
    const rawName = cmd.name.trim();
    if (!rawName) continue;
    const bareName = rawName.replace(/^[$\/]+/, '');
    if (!bareName) continue;
    const lower = bareName.toLowerCase();
    const matchedLocal = localByLower.get(lower);
    const kind: 'skill' | 'command' = cmd.kind === 'skill' || rawName.startsWith('$') || Boolean(matchedLocal) ? 'skill' : 'command';
    const displayToken = formatSkillToken(bareName, targetAgent, kind);
    const key = `${kind}:${lower}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      key,
      bareName,
      kind,
      insertText: displayToken + ' ',
      displayToken,
      description: cmd.description || matchedLocal?.description || '',
      ...(cmd.hint ? { hint: cmd.hint } : {}),
      sourceLabel: matchedLocal ? summarizeSources(matchedLocal) : (kind === 'skill' ? uiText("Session skill") : uiText("Command")),
      scope: 'live',
      nativeToAgent: true,
      agents: matchedLocal?.agents ?? [targetAgent],
      system: matchedLocal?.system,
    });
  }

  // 2. Cold read-only local Agent & project skills (available immediately on Turn 1 before ACP starts).
  for (const skill of localSkills ?? []) {
    const bareName = skill.name.trim();
    if (!bareName) continue;
    const lower = bareName.toLowerCase();
    const key = `skill:${lower}`;
    if (byKey.has(key)) continue;
    const displayToken = formatSkillToken(bareName, targetAgent, 'skill');
    byKey.set(key, {
      key,
      bareName,
      kind: 'skill',
      insertText: displayToken + ' ',
      displayToken,
      description: skill.description,
      sourceLabel: summarizeSources(skill),
      scope: skill.scope,
      nativeToAgent: isSkillNativeToAgent(skill.agents, skill.scope, targetAgent),
      agents: skill.agents,
      system: skill.system,
    });
  }

  // 3. Built-in Rho operation skills (rho.work-graph, rho.visual-lens, etc.) as secondary reference items.
  for (const op of operationSkills ?? []) {
    const bareName = (op.name || op.id || '').trim();
    if (!bareName) continue;
    const lower = bareName.toLowerCase();
    const key = `skill:${lower}`;
    if (byKey.has(key)) continue;
    const displayToken = formatSkillToken(bareName, targetAgent, 'skill');
    byKey.set(key, {
      key,
      bareName,
      kind: 'skill',
      insertText: displayToken + ' ',
      displayToken,
      description: op.description || op.intent || '',
      sourceLabel: op.owner && op.owner !== 'rho' ? uiText("Plugin · {0}", op.owner) : uiText("Rho built-in"),
      scope: 'rho',
      nativeToAgent: true,
      agents: ['rho'],
    });
  }

  const needle = query.trim().toLowerCase();
  const scored: Array<{ item: ComposerSuggestion; score: number }> = [];

  for (const item of byKey.values()) {
    // When user explicitly typed `$` with an empty query, show skills (not slash-only commands like `/status`).
    if (sigil === '$' && !needle && item.kind === 'command') continue;

    const nameLower = item.bareName.toLowerCase();
    const descLower = item.description.toLowerCase();
    const tokenLower = item.displayToken.toLowerCase();
    let score = 0;

    if (needle) {
      if (nameLower === needle || tokenLower === needle) score += 1000;
      else if (nameLower.startsWith(needle)) score += 550;
      else if (nameLower.split(/[-_.:/]+/).some(part => part.startsWith(needle))) score += 380;
      else if (nameLower.includes(needle)) score += 240;
      else if (descLower.includes(needle)) score += 120;
      else if (item.sourceLabel.toLowerCase().includes(needle)) score += 60;
      else continue;
    } else {
      score += 100;
    }

    if (item.scope === 'live') score += 85;
    if (item.scope === 'project') score += 75;
    if (item.nativeToAgent) score += 60;
    if (item.scope === 'rho') score -= 25;
    if (item.system) score -= 20;
    if (sigil === '$' && item.kind === 'skill') score += 40;
    if (sigil === '/' && item.kind === 'command' && !needle) score += 15;

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score || a.item.bareName.localeCompare(b.item.bareName));
  return {
    items: scored.slice(0, limit).map(entry => entry.item),
    total: scored.length,
  };
}
