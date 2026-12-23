import path from 'node:path';
import type { Backend } from './conversation-types.js';
import { knownAcpAgent, locate } from '@rho-workspace/plugin-agent/acp-command';
import { accessSync, constants as fsConstants } from 'node:fs';
import { homedir } from 'node:os';

export const builtIn: Backend[] = ['claude-acp', 'codex-acp', 'acp'];
const addedName = /^acp:[a-z0-9][a-z0-9-]{0,39}$/;
export const backendName = (value: unknown): value is Backend => typeof value === 'string' && (builtIn.includes(value as Backend) || addedName.test(value));
export const generic = (backend: string | undefined): backend is 'acp' | `acp:${string}` => backend === 'acp' || !!backend?.startsWith('acp:');
export type Command = { file: string; args: string[] };
export const sameCommand = (a: Command, b: Command) => a.file === b.file && a.args.length === b.args.length && a.args.every((arg, i) => arg === b.args[i]);
// DeepSeek Harness, OpenCode and Antigravity ACP command matchers for native continuation.
export const harnessCommand = (command?: Command) => !!command && (knownAcpAgent(command)?.id === 'dsh' || [command.file, ...command.args].some(part => /(^|[\\/])dsh(\.[a-z]+)?$/i.test(part)));
export const opencodeCommand = (command?: Command) => !!command && (knownAcpAgent(command)?.id === 'opencode' || [command.file, ...command.args].some(part => /(^|[\\/])opencode(\.[a-z]+)?$/i.test(part)));
export const antigravityCommand = (command?: Command) => !!command && (knownAcpAgent(command)?.id === 'antigravity' || knownAcpAgent(command)?.id === 'agy' || [command.file, ...command.args].some(part => /(^|[\\/])agy(\.[a-z]+)?$/i.test(part)));

function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Locates well-known ACP producer CLIs even when non-interactive shells omit user bin folders
// such as `~/.opencode/bin` or `~/.antigravity/bin` from PATH.
export function locateProducerAcpCommand(
  producer: 'opencode' | 'antigravity',
  env: NodeJS.ProcessEnv = process.env,
): Command | null {
  const home = env.HOME || homedir();
  const exe = process.platform === 'win32' ? '.exe' : '';
  const binName = producer === 'opencode' ? 'opencode' : 'agy';
  const fromPath = locate(binName, env);
  if (fromPath) return { file: path.resolve(fromPath), args: ['acp'] };
  const candidates = producer === 'opencode'
    ? [
        path.join(home, '.opencode', 'bin', `opencode${exe}`),
        path.join(home, '.local', 'bin', `opencode${exe}`),
      ]
    : [
        path.join(home, '.antigravity', 'bin', `agy${exe}`),
        path.join(home, '.gemini', 'bin', `agy${exe}`),
        path.join(home, '.local', 'bin', `agy${exe}`),
      ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return { file: path.resolve(candidate), args: ['acp'] };
  }
  return null;
}
