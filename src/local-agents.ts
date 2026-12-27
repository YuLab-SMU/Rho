import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locate } from '@rho-workspace/plugin-agent/acp-command';
import { locateProducerAcpCommand, type Command } from './agent-commands.js';
import type { Backend } from './conversation-types.js';
import type { OutsideAgent } from './agent-connect.js';

export interface DetectedLocalAgent {
  id: string;
  name: string;
  kind: 'desktop' | 'cli' | 'both';
  /** True when the Agent has local configuration, profile or session state (not just a bare binary). */
  configured: boolean;
  /** True when the Rho Skill is already installed in this Agent's user skills directory. */
  hasRhoSkill: boolean;
  /** Built-in or already-added Rho panel backend that drives this Agent, if any. */
  panelBackend: Backend | null;
  /** Direct one-click MCP connector supported by `session.connect`, if any. */
  directConnect: OutsideAgent | null;
  /** Command that starts this Agent in ACP mode when available locally. */
  acpCommand?: string[];
}

export interface DetectLocalAgentsOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  claudeExecutable?: string;
  codexExecutable?: string;
  acpCommand?: Command;
  added?: ReadonlyArray<{ backend: Backend; command: Command }>;
  /** Optional app root override for deterministic testing (defaults to macOS Applications folders). */
  appRoots?: readonly string[];
}

function exists(filePath: string): boolean {
  try {
    fs.accessSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isNonEmptyDir(dirPath: string): boolean {
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
    return fs.readdirSync(dirPath).length > 0;
  } catch {
    return false;
  }
}

function hasAnyMarker(paths: readonly string[]): boolean {
  for (const p of paths) {
    if (exists(p)) return true;
  }
  return false;
}

function findDesktopApp(names: readonly string[], platform: NodeJS.Platform, home: string, appRoots?: readonly string[]): boolean {
  if (platform !== 'darwin' && !appRoots) return false;
  const roots = appRoots ?? ['/Applications', path.join(home, 'Applications')];
  for (const root of roots) {
    for (const name of names) {
      if (exists(path.join(root, name))) return true;
    }
  }
  return false;
}

function sameCommand(a: Command, b: Command): boolean {
  return a.file === b.file && a.args.length === b.args.length && a.args.every((arg, i) => arg === b.args[i]);
}

function matchPanelBackend(
  id: string,
  acpCmd: Command | null,
  options: DetectLocalAgentsOptions,
): Backend | null {
  if (id === 'claude-code') return 'claude-acp';
  if (id === 'codex') return 'codex-acp';
  const matchers: Record<string, (cmd: Command) => boolean> = {
    'deepseek-harness': (c) => [c.file, ...c.args].some((p) => /(^|[\\/])dsh(\.[a-z]+)?$/i.test(p)),
    opencode: (c) => [c.file, ...c.args].some((p) => /(^|[\\/])opencode(\.[a-z]+)?$/i.test(p)),
    antigravity: (c) => [c.file, ...c.args].some((p) => /(^|[\\/])agy(\.[a-z]+)?$/i.test(p)),
  };
  const matches = (cmd?: Command) => {
    if (!cmd) return false;
    if (acpCmd && sameCommand(cmd, acpCmd)) return true;
    return matchers[id]?.(cmd) ?? false;
  };
  if (matches(options.acpCommand)) return 'acp';
  const foundAdded = options.added?.find((a) => matches(a.command));
  return foundAdded?.backend ?? null;
}

/**
 * Cold-read detection of locally installed and configured AI coding Agents.
 * Strictly read-only: checks PATH, standard desktop app locations and non-secret
 * directory/file existence markers. Never spawns a process or reads credentials.
 */
export function detectLocalAgents(options: DetectLocalAgentsOptions = {}): DetectedLocalAgent[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? env.HOME ?? os.homedir();
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const xdgData = env.XDG_DATA_HOME || path.join(home, '.local', 'share');

  const claudeDir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codexDir = env.CODEX_HOME || path.join(home, '.codex');
  const antigravityDir = env.ANTIGRAVITY_DATA_DIR || path.join(home, '.gemini', 'antigravity');
  const workbuddyDir = env.WORKBUDDY_HOME || path.join(home, '.workbuddy');
  const dshDir = env.DSH_HOME || path.join(home, '.dsh');
  const opencodeConfigDir = path.join(xdgConfig, 'opencode');
  const opencodeDataDir = env.OPENCODE_DATA_DIR || path.join(xdgData, 'opencode');
  const cursorDir = path.join(home, '.cursor');
  const hermesDir = path.join(home, '.hermes');
  const geminiDir = path.join(home, '.gemini');
  const qwenDir = path.join(home, '.qwen');
  const kimiDir = path.join(home, '.kimi');
  const codebuddyDir = path.join(home, '.codebuddy');
  const gooseDir = path.join(xdgConfig, 'goose');
  const droidDir = path.join(home, '.factory');
  const auggieDir = path.join(home, '.augment');

  const sharedAgentsRhoSkill = exists(path.join(home, '.agents', 'skills', 'rho', 'SKILL.md'));
  const hasSkill = (dir: string) => exists(path.join(dir, 'skills', 'rho', 'SKILL.md'));

  const out: DetectedLocalAgent[] = [];

  const push = (spec: {
    id: string;
    name: string;
    cli: string | null;
    desktop: boolean;
    configured: boolean;
    hasRhoSkill: boolean;
    directConnect?: OutsideAgent | null;
    acpCommand?: Command | null;
    panelBackend?: Backend | null;
  }) => {
    if (!spec.cli && !spec.desktop && !spec.configured) return;
    const kind: DetectedLocalAgent['kind'] =
      spec.cli && spec.desktop ? 'both' : spec.desktop ? 'desktop' : 'cli';
    const panelBackend =
      spec.panelBackend !== undefined
        ? spec.panelBackend
        : matchPanelBackend(spec.id, spec.acpCommand ?? null, options);
    out.push({
      id: spec.id,
      name: spec.name,
      kind,
      configured: spec.configured,
      hasRhoSkill: spec.hasRhoSkill,
      panelBackend,
      directConnect: spec.directConnect ?? null,
      ...(spec.acpCommand ? { acpCommand: [spec.acpCommand.file, ...spec.acpCommand.args] } : {}),
    });
  };

  // 1. Claude Code
  const claudeBin = locate(options.claudeExecutable || env.CLAUDE_CODE_EXECUTABLE || 'claude', env);
  push({
    id: 'claude-code',
    name: 'Claude Code',
    cli: claudeBin,
    desktop: false,
    configured: hasAnyMarker([
      path.join(claudeDir, 'settings.json'),
      path.join(claudeDir, 'credentials.json'),
      path.join(home, '.claude.json'),
    ]) || isNonEmptyDir(path.join(claudeDir, 'projects')),
    hasRhoSkill: hasSkill(claudeDir) || sharedAgentsRhoSkill,
    directConnect: claudeBin ? 'claude-code' : null,
    panelBackend: claudeBin ? 'claude-acp' : null,
  });

  // 2. Codex
  const codexBin = locate(options.codexExecutable || env.CODEX_PATH || 'codex', env);
  push({
    id: 'codex',
    name: 'Codex',
    cli: codexBin,
    desktop: findDesktopApp(['Codex.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([
      path.join(codexDir, 'config.toml'),
      path.join(codexDir, 'auth.json'),
    ]) || isNonEmptyDir(path.join(codexDir, 'sessions')),
    hasRhoSkill: hasSkill(codexDir) || sharedAgentsRhoSkill,
    directConnect: codexBin ? 'codex' : null,
    panelBackend: codexBin ? 'codex-acp' : null,
  });

  // 3. Antigravity
  const agyCmd = locateProducerAcpCommand('antigravity', { ...env, HOME: home });
  push({
    id: 'antigravity',
    name: 'Antigravity',
    cli: agyCmd?.file ?? null,
    desktop: findDesktopApp(['Antigravity.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([
      path.join(antigravityDir, 'mcp_config.json'),
    ]) || isNonEmptyDir(path.join(antigravityDir, 'brain')) || isNonEmptyDir(path.join(antigravityDir, 'skills')),
    hasRhoSkill: hasSkill(antigravityDir) || sharedAgentsRhoSkill,
    acpCommand: agyCmd,
  });

  // 4. DeepSeek Harness
  const dshBin = locate('dsh', env);
  const dshAcpProfile = exists(path.join(dshDir, 'profiles', 'acp', 'package.json'));
  const dshAcpCmd = dshBin && dshAcpProfile ? { file: path.resolve(dshBin), args: ['acp'] } : null;
  push({
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    cli: dshBin,
    desktop: findDesktopApp(['DeepSeek Harness.app', 'Harness.app'], platform, home, options.appRoots)
      || exists(path.join(dshDir, 'profiles', 'desktop')),
    configured: exists(path.join(dshDir, 'profiles', 'desktop')) || dshAcpProfile || isNonEmptyDir(path.join(dshDir, 'profiles')),
    hasRhoSkill: sharedAgentsRhoSkill,
    acpCommand: dshAcpCmd,
  });

  // 5. WorkBuddy
  push({
    id: 'workbuddy',
    name: 'WorkBuddy',
    cli: null,
    desktop: findDesktopApp(['WorkBuddy.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([
      path.join(workbuddyDir, 'mcp.json'),
      path.join(workbuddyDir, 'settings.json'),
    ]) || isNonEmptyDir(path.join(workbuddyDir, 'projects')) || isNonEmptyDir(path.join(workbuddyDir, 'skills')),
    hasRhoSkill: hasSkill(workbuddyDir),
    acpCommand: null,
  });

  // 6. OpenCode
  const opencodeCmd = locateProducerAcpCommand('opencode', { ...env, HOME: home });
  push({
    id: 'opencode',
    name: 'OpenCode',
    cli: opencodeCmd?.file ?? null,
    desktop: findDesktopApp(['OpenCode.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([
      path.join(opencodeConfigDir, 'opencode.json'),
      path.join(opencodeConfigDir, 'config.json'),
      path.join(opencodeDataDir, 'opencode.db'),
    ]) || isNonEmptyDir(opencodeDataDir) || isNonEmptyDir(path.join(home, '.opencode')),
    hasRhoSkill: hasSkill(opencodeConfigDir) || sharedAgentsRhoSkill,
    acpCommand: opencodeCmd,
  });

  // 7. Cursor
  const cursorAgentBin = locate('cursor-agent', env);
  const cursorCliBin = locate('cursor', env);
  push({
    id: 'cursor',
    name: 'Cursor',
    cli: cursorAgentBin ?? cursorCliBin,
    desktop: findDesktopApp(['Cursor.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([
      path.join(cursorDir, 'mcp.json'),
      path.join(cursorDir, 'cli-config.json'),
    ]) || isNonEmptyDir(path.join(cursorDir, 'skills')) || isNonEmptyDir(path.join(cursorDir, 'projects')),
    hasRhoSkill: hasSkill(cursorDir) || sharedAgentsRhoSkill,
    acpCommand: cursorAgentBin ? { file: path.resolve(cursorAgentBin), args: ['acp'] } : null,
  });

  // 8. Hermes Agent
  const hermesBin = locate('hermes', env);
  push({
    id: 'hermes',
    name: 'Hermes Agent',
    cli: hermesBin,
    desktop: false,
    configured: hasAnyMarker([
      path.join(hermesDir, 'config.yaml'),
      path.join(hermesDir, 'config.yml'),
      path.join(hermesDir, '.env'),
    ]) || isNonEmptyDir(path.join(hermesDir, 'sessions')),
    hasRhoSkill: hasSkill(hermesDir) || sharedAgentsRhoSkill,
    acpCommand: hermesBin ? { file: path.resolve(hermesBin), args: ['acp'] } : null,
  });

  // 9. Gemini CLI
  const geminiBin = locate('gemini', env);
  push({
    id: 'gemini-cli',
    name: 'Gemini CLI',
    cli: geminiBin,
    desktop: false,
    configured: hasAnyMarker([
      path.join(geminiDir, 'settings.json'),
      path.join(geminiDir, 'oauth_creds.json'),
    ]),
    hasRhoSkill: hasSkill(geminiDir) || sharedAgentsRhoSkill,
    acpCommand: geminiBin ? { file: path.resolve(geminiBin), args: ['--acp'] } : null,
  });

  // 10. Qwen Code
  const qwenBin = locate('qwen', env);
  push({
    id: 'qwen-code',
    name: 'Qwen Code',
    cli: qwenBin,
    desktop: false,
    configured: hasAnyMarker([
      path.join(qwenDir, 'settings.json'),
      path.join(qwenDir, 'oauth_creds.json'),
    ]),
    hasRhoSkill: hasSkill(qwenDir) || sharedAgentsRhoSkill,
    acpCommand: qwenBin ? { file: path.resolve(qwenBin), args: ['--acp'] } : null,
  });

  // 11. Kimi Code
  const kimiBin = locate('kimi', env);
  push({
    id: 'kimi-cli',
    name: 'Kimi Code',
    cli: kimiBin,
    desktop: false,
    configured: hasAnyMarker([
      path.join(kimiDir, 'config.toml'),
      path.join(kimiDir, 'config.json'),
    ]),
    hasRhoSkill: hasSkill(kimiDir) || sharedAgentsRhoSkill,
    acpCommand: kimiBin ? { file: path.resolve(kimiBin), args: ['acp'] } : null,
  });

  // 12. CodeBuddy
  const codebuddyBin = locate('codebuddy', env);
  push({
    id: 'codebuddy',
    name: 'CodeBuddy',
    cli: codebuddyBin,
    desktop: findDesktopApp(['CodeBuddy.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([
      path.join(codebuddyDir, 'settings.json'),
      path.join(codebuddyDir, 'config.json'),
    ]) || isNonEmptyDir(path.join(codebuddyDir, 'skills')),
    hasRhoSkill: hasSkill(codebuddyDir) || sharedAgentsRhoSkill,
    acpCommand: codebuddyBin ? { file: path.resolve(codebuddyBin), args: ['--acp'] } : null,
  });

  // 13. goose
  const gooseBin = locate('goose', env);
  push({
    id: 'goose',
    name: 'goose',
    cli: gooseBin,
    desktop: findDesktopApp(['Goose.app'], platform, home, options.appRoots),
    configured: hasAnyMarker([path.join(gooseDir, 'config.yaml'), path.join(gooseDir, 'profiles.yaml')]),
    hasRhoSkill: sharedAgentsRhoSkill,
    acpCommand: gooseBin ? { file: path.resolve(gooseBin), args: ['acp'] } : null,
  });

  // 14. Factory Droid
  const droidBin = locate('droid', env);
  push({
    id: 'droid',
    name: 'Factory Droid',
    cli: droidBin,
    desktop: false,
    configured: hasAnyMarker([path.join(droidDir, 'settings.json'), path.join(droidDir, 'config.json')]),
    hasRhoSkill: hasSkill(droidDir) || sharedAgentsRhoSkill,
    acpCommand: droidBin ? { file: path.resolve(droidBin), args: ['exec', '--output-format', 'acp-daemon'] } : null,
  });

  // 15. Auggie CLI
  const auggieBin = locate('auggie', env);
  push({
    id: 'auggie',
    name: 'Auggie CLI',
    cli: auggieBin,
    desktop: false,
    configured: hasAnyMarker([path.join(auggieDir, 'settings.json'), path.join(auggieDir, 'session.json')]),
    hasRhoSkill: sharedAgentsRhoSkill,
    acpCommand: auggieBin ? { file: path.resolve(auggieBin), args: ['--acp'] } : null,
  });

  return out;
}
