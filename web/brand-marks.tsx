import { useEffect, useState, type CSSProperties } from 'react';
import type { AgentIcon } from '@rho-workspace/plugin-agent-icons';
import './brand-marks.css';

// The marks of the Agents and model makers Rho names come from the Agent icons plugin (~185 KiB
// of inline SVG data URIs). We load that full SVG catalog asynchronously on first mark mount so
// the initial Home/Studio JS bundle stays under budget, while keeping a tiny synchronous metadata
// fallback for the core Agent names so labels never flicker on frame 1.
type AgentIconsModule = typeof import('@rho-workspace/plugin-agent-icons');
let iconsModule: AgentIconsModule | null = null;
let iconsPromise: Promise<AgentIconsModule> | null = null;
const listeners = new Set<() => void>();

function loadIconsModule(): Promise<AgentIconsModule> {
  if (!iconsPromise) {
    iconsPromise = import('@rho-workspace/plugin-agent-icons').then(mod => {
      iconsModule = mod;
      for (const listener of listeners) listener();
      return mod;
    });
  }
  return iconsPromise;
}

function useBrandIconsReady(): boolean {
  const [ready, setReady] = useState(Boolean(iconsModule));
  useEffect(() => {
    if (iconsModule) { setReady(true); return; }
    const notify = () => setReady(true);
    listeners.add(notify);
    void loadIconsModule().catch(() => {});
    return () => { listeners.delete(notify); };
  }, []);
  return ready;
}

const coreAgents: ReadonlyArray<{ id: string; name: string; aliases: ReadonlyArray<string> }> = [
  { id: 'claude-code', name: 'Claude Code', aliases: ['claude-code', 'claudecode', 'claude-acp', 'claude-agent-acp', 'claude-cli'] },
  { id: 'codex', name: 'Codex', aliases: ['codex', 'codex-acp', 'codex-cli', 'codex-mcp-client'] },
  { id: 'antigravity', name: 'Antigravity', aliases: ['antigravity', 'agy'] },
  { id: 'workbuddy', name: 'WorkBuddy', aliases: ['workbuddy', 'work-buddy'] },
  { id: 'opencode', name: 'OpenCode', aliases: ['opencode', 'open-code'] },
  { id: 'deepseek-harness', name: 'DeepSeek Harness', aliases: ['deepseek-harness', 'dsh', 'dsh-mcp-client'] },
  { id: 'hermes', name: 'Hermes Agent', aliases: ['hermes', 'hermes-agent'] },
  { id: 'gemini-cli', name: 'Gemini CLI', aliases: ['gemini-cli'] },
  { id: 'qwen-code', name: 'Qwen Code', aliases: ['qwen-code'] },
  { id: 'kimi-cli', name: 'Kimi CLI', aliases: ['kimi-cli', 'kimi-code'] },
  { id: 'github-copilot', name: 'GitHub Copilot', aliases: ['github-copilot', 'githubcopilot', 'copilot-cli', 'gh-copilot'] },
  { id: 'cursor', name: 'Cursor', aliases: ['cursor', 'cursor-agent'] },
  { id: 'windsurf', name: 'Windsurf', aliases: ['windsurf'] },
  { id: 'cline', name: 'Cline', aliases: ['cline'] },
  { id: 'openhands', name: 'OpenHands', aliases: ['openhands', 'open-hands'] },
];

const words = (name: string) => '-' + name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join('-') + '-';
function fallbackAgent(name: string) {
  const text = words(name);
  return coreAgents.find(entry => entry.aliases.some(alias => text.includes('-' + alias + '-'))) ?? null;
}

export type Brand = string;
export function brandOf(name: string): Brand | null {
  if (iconsModule) return iconsModule.agentIcon(name)?.id ?? null;
  return fallbackAgent(name)?.id ?? null;
}
// The Agent's product name when the catalog knows the Agent, else the name as it was given.
export function agentDisplayName(name: string) {
  if (iconsModule) return iconsModule.agentName(name);
  return fallbackAgent(name)?.name ?? name;
}

// A one-colour mark takes the theme's ink, so it shows on light and dark alike; a coloured
// mark is drawn as its maker made it. Either way it is an image, never markup in the page.
export function BrandMark({ brand, size = 18 }: { brand: Brand; size?: number }) {
  useBrandIconsReady();
  const icon: AgentIcon | null = iconsModule ? iconsModule.agentIconById(brand) : null;
  if (!icon) {
    const initial = [...brand.trim()][0]?.toUpperCase() ?? '·';
    return <span className={'provider-mark hue-' + hueOf(brand)} style={{ width: size, height: size, fontSize: Math.round(size * 0.56) }} aria-hidden="true">{initial}</span>;
  }
  const style = { width: size, height: size, ...(icon.ink ? { '--mark': `url("${icon.src}")` } : { backgroundImage: `url("${icon.src}")` }) } as CSSProperties;
  return <span className={'maker-mark maker-' + icon.id + (icon.ink ? ' ink' : '')} style={style} aria-hidden="true" />;
}

const hues = ['moss', 'iris', 'sky', 'clay', 'rose'] as const;
function hueOf(name: string) { let h = 0; for (const char of name) h = (h * 31 + char.codePointAt(0)!) >>> 0; return hues[h % hues.length]; }
// A provider's own mark when the catalog has it, otherwise its initial.
export function ProviderMark({ name, size = 18 }: { name: string; size?: number }) {
  useBrandIconsReady();
  const brand = brandOf(name);
  if (brand && iconsModule) return <BrandMark brand={brand} size={size} />;
  const initial = [...name.trim()][0]?.toUpperCase() ?? '·';
  return <span className={'provider-mark hue-' + hueOf(name)} style={{ width: size, height: size, fontSize: Math.round(size * 0.56) }} aria-hidden="true">{initial}</span>;
}
