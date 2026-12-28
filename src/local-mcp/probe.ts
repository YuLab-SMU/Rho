import os from 'node:os';
import { endProgram, spawnProgram } from '../programs.js';
import type { localMcpLimits, RawServerRecord, TestLocalMcpResult, TestLocalMcpTool } from './types.js';

function extractTools(result: unknown): TestLocalMcpTool[] {
  const list = (result as { tools?: unknown[] } | null)?.tools;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 80).flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const obj = item as Record<string, unknown>;
    if (typeof obj.name !== 'string') return [];
    return [{
      name: obj.name,
      ...(typeof obj.description === 'string' && obj.description.trim()
        ? { description: obj.description.trim().slice(0, 180) }
        : {}),
    }];
  });
}

function testStdioMcp(rec: RawServerRecord, limits: typeof localMcpLimits): Promise<TestLocalMcpResult> {
  const started = Date.now();
  return new Promise(resolve => {
    if (!rec.command) {
      resolve({ ok: false, transport: 'stdio', latencyMs: 0, error: 'No command configured.' });
      return;
    }
    let settled = false;
    const child = spawnProgram(rec.command, rec.args ?? [], {
      cwd: rec.cwd || os.homedir(),
      env: { ...process.env, ...rec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdoutBuf = '';
    let stderrBuf = '';
    let protocolVersion: string | undefined;
    let serverInfo: { name: string; version?: string } | undefined;
    let initDone = false;

    const finish = (result: TestLocalMcpResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      endProgram(child);
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: initDone,
        transport: 'stdio',
        latencyMs: Date.now() - started,
        ...(protocolVersion ? { protocolVersion } : {}),
        ...(serverInfo ? { serverInfo } : {}),
        ...(initDone
          ? { note: 'Handshake succeeded, but tools/list timed out.' }
          : { error: `Timed out after ${Math.round(limits.testTimeoutMs / 1000)}s waiting for MCP initialize response.${stderrBuf.trim() ? ' ' + stderrBuf.trim().slice(0, 220) : ''}` }),
      });
    }, limits.testTimeoutMs);

    const handleMessage = (msg: Record<string, unknown>) => {
      if (msg.id === 1) {
        if (msg.error) {
          const errMsg = typeof (msg.error as { message?: string }).message === 'string'
            ? (msg.error as { message: string }).message
            : 'Initialize returned an error.';
          finish({ ok: false, transport: 'stdio', latencyMs: Date.now() - started, error: errMsg });
          return;
        }
        const res = (msg.result ?? {}) as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } };
        protocolVersion = typeof res.protocolVersion === 'string' ? res.protocolVersion : undefined;
        if (res.serverInfo?.name) {
          serverInfo = {
            name: res.serverInfo.name,
            ...(res.serverInfo.version ? { version: res.serverInfo.version } : {}),
          };
        }
        initDone = true;
        try {
          child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
        } catch {
          finish({ ok: true, transport: 'stdio', latencyMs: Date.now() - started, protocolVersion, serverInfo, note: 'Initialized. Could not list tools.' });
        }
      } else if (initDone && msg.id === 2) {
        const page = msg.result as { tools?: unknown[]; nextCursor?: string } | undefined;
        const tools = extractTools(page);
        const note = msg.error || !Array.isArray(page?.tools) ? 'Initialized. Could not list tools.'
          : page.nextCursor !== undefined || page.tools.length !== tools.length ? 'Only part of the tool list is shown.' : undefined;
        finish({
          ok: true,
          transport: 'stdio',
          latencyMs: Date.now() - started,
          ...(protocolVersion ? { protocolVersion } : {}),
          ...(serverInfo ? { serverInfo } : {}),
          ...(note ? { note } : { toolCount: tools.length }),
          ...(tools.length || !note ? { tools } : {}),
        });
      }
    };

    child.stdin?.on('error', () => {
      const details = initDone ? { note: 'Initialized. Could not list tools.' } : { error: 'Could not send the initialization request.' };
      finish({ ok: initDone, transport: 'stdio', latencyMs: Date.now() - started, protocolVersion, serverInfo, ...details });
    });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of [...lines, stdoutBuf]) {
        if (Buffer.byteLength(line) > limits.maxOutputBytes * 4) {
          const details = initDone ? { note: 'Initialized. MCP response exceeded the byte limit.' } : { error: 'MCP response exceeded the byte limit.' };
          finish({ ok: initDone, transport: 'stdio', latencyMs: Date.now() - started, protocolVersion, serverInfo, ...details });
          return;
        }
      }
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed) as Record<string, unknown>;
          if (msg && typeof msg === 'object') handleMessage(msg);
        } catch {
          /* ignore non-JSON log lines printed before JSON-RPC frames */
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < limits.maxOutputBytes) stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(0, limits.maxOutputBytes);
    });
    child.on('error', error => {
      finish({
        ok: false,
        transport: 'stdio',
        latencyMs: Date.now() - started,
        error: error.message,
      });
    });
    child.on('close', code => {
      if (!settled) {
        finish({
          ok: initDone,
          transport: 'stdio',
          latencyMs: Date.now() - started,
          ...(protocolVersion ? { protocolVersion } : {}),
          ...(serverInfo ? { serverInfo } : {}),
          ...(initDone
            ? { note: 'Initialized. Could not list tools.' }
            : { error: `Process exited (code ${code ?? 'null'}) before completing MCP handshake.${stderrBuf.trim() ? ' ' + stderrBuf.trim().slice(0, 240) : ''}` }),
        });
      }
    });

    try {
      child.stdin?.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'rho-mcp-probe', version: '1.0.0' },
        },
      }) + '\n');
    } catch (error) {
      finish({
        ok: false,
        transport: 'stdio',
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : 'Failed to write initialize request.',
      });
    }
  });
}

export async function probeServer(rec: RawServerRecord, limits: typeof localMcpLimits): Promise<TestLocalMcpResult> {
  if (rec.transport === 'stdio') return testStdioMcp(rec, limits);
  const transport = rec.transport;
  if (transport !== 'http' && transport !== 'sse') {
    return { ok: false, transport, latencyMs: 0, error: 'Unsupported MCP server transport.' };
  }
  if (!rec.url) return { ok: false, transport, latencyMs: 0, error: 'No URL configured.' };
  const started = Date.now();
  const { probeHttpMcp } = await import('@rho-workspace/plugin-agent/mcp-probe');
  const result = await probeHttpMcp({
    url: rec.url, headers: rec.headers, transport,
    timeoutMs: limits.testTimeoutMs, maxResponseBytes: limits.maxOutputBytes * 4, maxTools: 80,
  });
  return { ...result, latencyMs: Date.now() - started };
}
