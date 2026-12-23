import { consoleFacts, terminalFacts } from '../terminal-work.js';
import type { LiveProjectPorts } from './service.js';

let loaded: Promise<typeof import('@rho-workspace/plugin-console') | null> | undefined;
const consoleOwner = () => loaded ??= import('@rho-workspace/plugin-console').catch(() => null);

// Only bounded command records, never a log, output page or screen recording.
// Keep a failed source distinct from a successful empty read.
export async function commandHistory(root: string, ports: LiveProjectPorts, name: (id: string) => string) {
  const owner = await consoleOwner();
  const limits = ports.commandLimits ?? {};
  const terminalLimit = limits.terminal ?? owner?.commandLimits.maxCommands ?? 500;
  const consoleLimit = limits.console ?? owner?.consoleLimits.maxRecords ?? 200;
  const outputLimit = limits.output ?? owner?.commandLimits.commandOutputBytes ?? 16384;
  const issues: string[] = [];
  let terminal: ReturnType<typeof terminalFacts> = [], commands: ReturnType<typeof consoleFacts> = [];
  try {
    const records = await ports.readTerminalCommands?.() ?? await owner?.readTerminalCommandsCold(root, ports.consoleMetadata);
    if (!Array.isArray(records)) throw Error('missing terminal owner');
    if (records.length > terminalLimit) issues.push('Terminal history truncated at ' + terminalLimit + ' commands.');
    const selected = records.slice(-terminalLimit).map(c => {
      if (!c.output || Buffer.byteLength(c.output) <= outputLimit) return c;
      const bytes = Buffer.from(c.output);
      let end = outputLimit;
      while (end && (bytes[end]! & 0xc0) === 0x80) end--;
      issues.push('Terminal output truncated at ' + outputLimit + ' bytes.');
      return { ...c, cut: true, output: bytes.subarray(0, end).toString(), outputBytes: Math.max(c.outputBytes, bytes.length) };
    });
    terminal = terminalFacts(selected, name);
  } catch { issues.push('Terminal history unavailable.'); }
  try {
    const records = await ports.readConsoleCommands?.() ?? await owner?.readConsoleCommandsCold(root, ports.consoleMetadata);
    if (!Array.isArray(records)) throw Error('missing console owner');
    if (records.length > consoleLimit) issues.push('Console history truncated at ' + consoleLimit + ' commands.');
    commands = consoleFacts(records.slice(-consoleLimit), name);
  } catch { issues.push('Console history unavailable.'); }
  return { terminal, commands, issues: [...new Set(issues)] };
}
