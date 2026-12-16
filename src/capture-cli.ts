import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RhoClient } from './client.js';
import { findProject } from './connect-cli.js';
import { running } from './running.js';
import { warnIfStaleService } from './background.js';
import { defaultStateDirectory } from './agent-connect.js';
import {
  CaptureError,
  captureLimits,
  captureMotion,
  captureReplay,
  captureShot,
  captureStoryboard,
  inferFormat,
  launchCaptureBrowser,
  parseDpr,
  parseViewport,
  probeMediaTools,
  type CaptureChrome,
  type CapturePage,
  type CapturePanel,
  type OutputTarget,
  type ReplayGranularity,
  type Storyboard,
} from './capture/index.js';

export const captureUsage = `Capture Rho screens and deterministic layout/action sequences to PNG, GIF, MP4 or WebM:
  rho capture shot [PROJECT_FOLDER] --out FILE.png [OPTIONS]
  rho capture script STORYBOARD.json [--project PROJECT_FOLDER] --out FILE [OPTIONS]
  rho capture motion STORYBOARD.json [--project PROJECT_FOLDER] --out FILE [OPTIONS]
  rho capture replay [PROJECT_FOLDER] [--conversation ID] --out FILE [OPTIONS]
  rho capture doctor [--json]

Shot options:
  --out FILE                PNG file to write (required)
  --page NAME               overview|studio|graph|skills|review|agent|plugins (default: studio when --workspace is given, else overview)
  --workspace ID            Studio composition ID (e.g. workspace); prevents conversation layout takeover
  --conversation ID         Conversation ID to show in Studio or Agent panel
  --panel MODE              none|agent|notes
  --replay-at MS            Historical replay timestamp in epoch milliseconds
  --chrome MODE             full|stage (stage hides project sidebar and topbar)
  --view VIEW_ID            Crop screenshot to one visible view ([data-rho-view-id])
  --viewport WxH            Browser viewport size (default: 1440x880)
  --dpr N                   Device pixel ratio, 1..2 (default: 2)

Script / Motion options:
  --project FOLDER          Project folder (default: current directory)
  --mode MODE               script|motion (default: storyboard.mode or script; motion uses CDP screencast)
  --max-duration MS         Max duration budget for motion capture (default/max: ${captureLimits.maxDurationMs})
  --out FILE                Primary output (.gif, .mp4, .webm or .png; required)
  --also FILE[,FILE...]     Additional outputs encoded from the same capture pass (repeatable)
  --width N                 Output video/GIF width in pixels (height scales to an even integer)
  --fps N                   Frames per second for GIF/MP4/WebM (default: ${captureLimits.defaultFps}, motion: 15)
  --no-optimize             Skip ImageMagick delta optimization for GIF
  --keep-frames DIR         Keep lossless per-stage PNG frames in DIR
  --viewport WxH            Override storyboard viewport
  --dpr N                   Override storyboard device pixel ratio
  --chrome MODE             Override storyboard chrome (full|stage)

Replay options:
  --conversation ID         Conversation or external session ID to replay (default: newest active)
  --granularity MODE        chapter|step (default: chapter)
  --from MS                 Start timestamp filter in epoch milliseconds
  --to MS                   End timestamp filter in epoch milliseconds
  --panel MODE              none|agent|notes (default: agent)
  --chrome MODE             full|stage (default: full)
  --out FILE                Primary output (.gif, .mp4, .webm or .png; required)
  --also FILE[,FILE...]     Additional outputs encoded from the same replay pass
  --width N                 Output video/GIF width in pixels (height scales to an even integer)
  --fps N                   Frames per second (default: ${captureLimits.defaultFps})
  --keep-frames DIR         Keep lossless per-moment PNG frames in DIR

Connection & common options:
  --state-dir DIR           Rho service state directory
  --url URL                 Explicit Rho base URL (use with --project-id)
  --project-id ID           Explicit Rho project ID (use with --url or --state-dir)
  --browser NAME            auto|chrome|msedge|chromium|PATH (default: auto)
  --settle-timeout MS       Max wait per step for views to settle (default: ${captureLimits.settleTimeoutMs})
  --manifest FILE           Write redacted capture-manifest.json to FILE (default: <out>.manifest.json)
  --no-manifest             Do not write a manifest file
  --json                    Print machine-readable JSON on stdout
  -h, --help                Show this help
`;

const validPages = new Set<CapturePage>(['overview', 'studio', 'graph', 'research', 'skills', 'review', 'agent', 'settings', 'console', 'notebook', 'rho-skills', 'files', 'plugins']);

function parsePage(value: string | undefined): CapturePage | undefined {
  if (!value) return undefined;
  if (!validPages.has(value as CapturePage)) {
    throw new CaptureError('usage', `Unknown --page "${value}".`, `Use one of: ${[...validPages].join(', ')}.`);
  }
  return value as CapturePage;
}

function parseChrome(value: string | undefined): CaptureChrome | undefined {
  if (!value) return undefined;
  if (value !== 'full' && value !== 'stage') {
    throw new CaptureError('usage', `Unknown --chrome "${value}".`, 'Use --chrome full or --chrome stage.');
  }
  return value;
}

function parsePanel(value: string | undefined): CapturePanel | undefined {
  if (!value) return undefined;
  if (value !== 'none' && value !== 'agent' && value !== 'notes') {
    throw new CaptureError('usage', `Unknown --panel "${value}".`, 'Use --panel none, agent or notes.');
  }
  return value;
}

function parseOptionalInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value.trim())) {
    throw new CaptureError('usage', `${flag} must be a non-negative integer, not "${value}".`, `Pass a whole number for ${flag}.`);
  }
  return Number(value.trim());
}

async function verifyProjectRootOnDisk(client: RhoClient, projectId: string): Promise<string | undefined> {
  const projects = await client.call('project.list', {}).catch(() => null);
  if (!Array.isArray(projects)) return undefined;
  const matched = projects.find(p => p.id === projectId);
  if (!matched) return undefined;
  const exists = !matched.missingRoot && await fs.stat(matched.root).then(s => s.isDirectory(), () => false);
  if (!exists) {
    throw new CaptureError(
      'unreachable',
      `Registered project "${path.basename(matched.root)}" (${projectId}) points to a missing folder on disk: ${matched.root}.`,
      `Recreate the folder or remove the stale registration with "rho remove ${JSON.stringify(matched.root)}".`,
    );
  }
  return path.basename(matched.root);
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

async function findLocalStateForUrl(baseUrl: string): Promise<{ stateDir: string; client: RhoClient } | null> {
  const target = normalizeBaseUrl(baseUrl);
  const candidates = new Set<string>([
    ...(await running()).map(note => path.resolve(note.stateDirectory)),
    path.resolve(defaultStateDirectory()),
  ]);
  for (const stateDir of candidates) {
    const client = await RhoClient.fromFile(path.join(stateDir, 'connection.json')).catch(() => null);
    if (client && normalizeBaseUrl(client.connection.url) === target) {
      return { stateDir, client };
    }
  }
  return null;
}

async function resolveConnection(opts: {
  folder?: string;
  stateDir?: string;
  url?: string;
  projectId?: string;
}): Promise<{ baseUrl: string; projectId: string; projectName?: string; client?: RhoClient }> {
  if (opts.url && opts.projectId) {
    let client: RhoClient | undefined;
    let projectName: string | undefined;
    if (opts.stateDir) {
      const stateDir = path.resolve(opts.stateDir);
      await warnIfStaleService(stateDir);
      client = await RhoClient.fromFile(path.join(stateDir, 'connection.json')).catch(() => undefined);
      if (client) projectName = await verifyProjectRootOnDisk(client, opts.projectId);
    } else {
      const local = await findLocalStateForUrl(opts.url);
      if (local) {
        await warnIfStaleService(local.stateDir);
        client = local.client;
        projectName = await verifyProjectRootOnDisk(client, opts.projectId);
      }
    }
    return { baseUrl: opts.url, projectId: opts.projectId, projectName, client };
  }
  if (opts.projectId && opts.stateDir) {
    const stateDir = path.resolve(opts.stateDir);
    await warnIfStaleService(stateDir);
    const client = await RhoClient.fromFile(path.join(stateDir, 'connection.json'));
    const projectName = await verifyProjectRootOnDisk(client, opts.projectId);
    return { baseUrl: client.connection.url, projectId: opts.projectId, projectName, client };
  }
  const asked = path.resolve(opts.folder ?? process.cwd());
  const folder = await fs.realpath(asked).catch(() => null);
  const isDir = folder ? await fs.stat(folder).then(s => s.isDirectory(), () => false) : false;
  if (!folder || !isDir) {
    throw new CaptureError(
      'unreachable',
      `Project folder does not exist on disk: ${asked}.`,
      `Recreate the folder and run "rho open", or remove a stale registration with "rho remove ${JSON.stringify(asked)}".`,
    );
  }
  const found = await findProject(folder, opts.stateDir ? path.resolve(opts.stateDir) : null, { includeSources: true });
  if (!found.found) {
    throw new CaptureError('unreachable', found.message, 'Start Rho and open the project with "rho open <folder>", or pass --url and --project-id.');
  }
  await warnIfStaleService(found.found.state);
  return {
    baseUrl: found.found.client.connection.url,
    projectId: found.found.project.id,
    projectName: path.basename(found.found.project.root),
    client: found.found.client,
  };
}

function defaultManifestPath(outFile: string, disabled: boolean, explicit?: string): string | undefined {
  if (disabled) return undefined;
  if (explicit) return path.resolve(explicit);
  const parsed = path.parse(path.resolve(outFile));
  return path.join(parsed.dir, `${parsed.name}.manifest.json`);
}

function printResult(json: boolean, payload: Record<string, unknown>, summaryLines: string[]) {
  if (json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    process.stdout.write(summaryLines.join('\n') + '\n');
  }
}

async function runDoctor(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    allowPositionals: false,
    options: { browser: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) { process.stdout.write(captureUsage); return 0; }
  const media = await probeMediaTools();
  let browserStatus: { ok: boolean; name?: string; version?: string; error?: string };
  try {
    const { browser, name } = await launchCaptureBrowser(values.browser ?? 'auto');
    const version = browser.version();
    await browser.close();
    browserStatus = { ok: true, name, version };
  } catch (error) {
    browserStatus = { ok: false, error: (error as Error).message };
  }
  const ok = browserStatus.ok;
  printResult(
    Boolean(values.json),
    { ok, tool: 'rho-capture', browser: browserStatus, media, limits: captureLimits },
    [
      `browser: ${browserStatus.ok ? `ok (${browserStatus.name}, ${browserStatus.version})` : `missing (${browserStatus.error})`}`,
      `ffmpeg:  ${media.ffmpeg ? `ok (${media.ffmpegVersion ?? 'available'})` : 'missing (PNG capture still works; install ffmpeg for GIF/MP4/WebM)'}`,
      `ffprobe: ${media.ffprobe ? 'ok' : 'missing'}`,
      `magick:  ${media.magick ? 'ok (GIF delta optimization available)' : 'optional (not installed)'}`,
    ],
  );
  return ok ? 0 : 2;
}

async function runShot(args: string[]): Promise<number> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      page: { type: 'string' },
      workspace: { type: 'string' },
      conversation: { type: 'string' },
      panel: { type: 'string' },
      'replay-at': { type: 'string' },
      chrome: { type: 'string' },
      view: { type: 'string' },
      viewport: { type: 'string' },
      dpr: { type: 'string' },
      'state-dir': { type: 'string' },
      url: { type: 'string' },
      'project-id': { type: 'string' },
      browser: { type: 'string' },
      'settle-timeout': { type: 'string' },
      manifest: { type: 'string' },
      'no-manifest': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const { values, positionals } = parsed;
  if (values.help) { process.stdout.write(captureUsage); return 0; }
  if (positionals.length > 1) throw new CaptureError('usage', 'Give at most one project folder.', 'Run "rho capture --help" to see usage.');
  if (!values.out) throw new CaptureError('usage', 'Missing required --out FILE.png.', 'Pass --out shot.png.');

  const conn = await resolveConnection({ folder: positionals[0], stateDir: values['state-dir'], url: values.url, projectId: values['project-id'] });
  const outcome = await captureShot({
    baseUrl: conn.baseUrl,
    projectId: conn.projectId,
    projectName: conn.projectName,
    page: parsePage(values.page),
    workspace: values.workspace,
    conversation: values.conversation,
    panel: parsePanel(values.panel),
    replayAt: parseOptionalInt(values['replay-at'], '--replay-at'),
    chrome: parseChrome(values.chrome),
    view: values.view,
    viewport: values.viewport ? parseViewport(values.viewport) : undefined,
    dpr: values.dpr !== undefined ? parseDpr(values.dpr) : undefined,
    browser: values.browser,
    settleTimeoutMs: parseOptionalInt(values['settle-timeout'], '--settle-timeout'),
    out: values.out,
    manifestPath: defaultManifestPath(values.out, Boolean(values['no-manifest']), values.manifest),
  });
  const out = outcome.manifest.outputs[0]!;
  printResult(
    Boolean(values.json),
    { ok: true, ...outcome.manifest, ...(outcome.manifestPath ? { manifest: outcome.manifestPath } : {}) },
    [
      `captured ${out.format.toUpperCase()}: ${out.path} (${out.width ?? '?'}x${out.height ?? '?'}, ${(out.bytes / 1024).toFixed(1)} KB, settled ${outcome.manifest.stages[0]!.settledMs} ms)`,
      ...(outcome.manifest.partial ? [`warning: ${outcome.manifest.partialReason ?? 'capture was partial'}`] : []),
      ...(outcome.manifestPath ? [`manifest: ${outcome.manifestPath}`] : []),
    ],
  );
  return 0;
}

async function runScript(args: string[], forcedMode?: 'script' | 'motion'): Promise<number> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      mode: { type: 'string' },
      'max-duration': { type: 'string' },
      out: { type: 'string', short: 'o' },
      also: { type: 'string', multiple: true },
      width: { type: 'string' },
      fps: { type: 'string' },
      'no-optimize': { type: 'boolean' },
      'keep-frames': { type: 'string' },
      viewport: { type: 'string' },
      dpr: { type: 'string' },
      chrome: { type: 'string' },
      'state-dir': { type: 'string' },
      url: { type: 'string' },
      'project-id': { type: 'string' },
      browser: { type: 'string' },
      'settle-timeout': { type: 'string' },
      manifest: { type: 'string' },
      'no-manifest': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const { values, positionals } = parsed;
  if (values.help) { process.stdout.write(captureUsage); return 0; }
  if (positionals.length !== 1) throw new CaptureError('usage', 'Give exactly one storyboard JSON file.', 'Run "rho capture script storyboard.json --out out.gif".');
  if (!values.out) throw new CaptureError('usage', 'Missing required --out FILE.', 'Pass --out out.gif (or .mp4 / .webm / .png).');

  const storyboardFile = path.resolve(positionals[0]!);
  let storyboard: Storyboard;
  try {
    storyboard = JSON.parse(await fs.readFile(storyboardFile, 'utf8')) as Storyboard;
  } catch (error) {
    throw new CaptureError('usage', `Could not read storyboard ${storyboardFile}: ${(error as Error).message}`, 'Verify that the path points to valid JSON.');
  }

  const requestedMode = forcedMode ?? values.mode ?? storyboard.mode ?? 'script';
  if (requestedMode !== 'script' && requestedMode !== 'motion') {
    throw new CaptureError('usage', `Unknown --mode "${requestedMode}".`, 'Use --mode script or --mode motion.');
  }

  const rawOutputs = [values.out, ...(values.also ?? []).flatMap(item => item.split(',').map(s => s.trim()).filter(Boolean))];
  const outputs: OutputTarget[] = rawOutputs.map(file => ({ path: path.resolve(file), format: inferFormat(file) }));

  const conn = await resolveConnection({ folder: values.project, stateDir: values['state-dir'], url: values.url, projectId: values['project-id'] });
  const sharedOptions = {
    baseUrl: conn.baseUrl,
    projectId: conn.projectId,
    projectName: conn.projectName,
    client: conn.client,
    storyboard,
    viewport: values.viewport ? parseViewport(values.viewport) : undefined,
    dpr: values.dpr !== undefined ? parseDpr(values.dpr) : undefined,
    chrome: parseChrome(values.chrome),
    browser: values.browser,
    settleTimeoutMs: parseOptionalInt(values['settle-timeout'], '--settle-timeout'),
    outputs,
    width: parseOptionalInt(values.width, '--width'),
    fps: parseOptionalInt(values.fps, '--fps'),
    optimizeGif: !values['no-optimize'],
    keepFramesDir: values['keep-frames'],
    manifestPath: defaultManifestPath(values.out, Boolean(values['no-manifest']), values.manifest),
  };
  const outcome = requestedMode === 'motion'
    ? await captureMotion({ ...sharedOptions, maxDurationMs: parseOptionalInt(values['max-duration'], '--max-duration') })
    : await captureStoryboard(sharedOptions);

  const lines = outcome.manifest.outputs.map(o =>
    `exported ${o.format.toUpperCase()}: ${o.path} (${o.width ?? '?'}x${o.height ?? '?'}${o.frames ? `, ${o.frames} frames` : ''}${o.durationSeconds ? `, ${o.durationSeconds}s` : ''}, ${(o.bytes / 1024).toFixed(1)} KB)${o.warning ? ` · ${o.warning}` : ''}`,
  );
  if (outcome.manifest.partial) lines.push(`warning: ${outcome.manifest.partialReason ?? 'capture was partial'}`);
  if (outcome.manifestPath) lines.push(`manifest: ${outcome.manifestPath}`);

  printResult(
    Boolean(values.json),
    { ok: true, ...outcome.manifest, ...(outcome.manifestPath ? { manifest: outcome.manifestPath } : {}), ...(outcome.framesDir ? { framesDir: outcome.framesDir } : {}) },
    lines,
  );
  return 0;
}

async function runReplay(args: string[]): Promise<number> {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      conversation: { type: 'string' },
      granularity: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      panel: { type: 'string' },
      chrome: { type: 'string' },
      out: { type: 'string', short: 'o' },
      also: { type: 'string', multiple: true },
      width: { type: 'string' },
      fps: { type: 'string' },
      'no-optimize': { type: 'boolean' },
      'keep-frames': { type: 'string' },
      viewport: { type: 'string' },
      dpr: { type: 'string' },
      'state-dir': { type: 'string' },
      url: { type: 'string' },
      'project-id': { type: 'string' },
      browser: { type: 'string' },
      'settle-timeout': { type: 'string' },
      manifest: { type: 'string' },
      'no-manifest': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const { values, positionals } = parsed;
  if (values.help) { process.stdout.write(captureUsage); return 0; }
  if (positionals.length > 1) throw new CaptureError('usage', 'Give at most one project folder.', 'Run "rho capture --help" to see usage.');
  if (!values.out) throw new CaptureError('usage', 'Missing required --out FILE.', 'Pass --out replay.mp4 (or .gif / .webm / .png).');

  let granularity: ReplayGranularity | undefined;
  if (values.granularity !== undefined) {
    if (values.granularity !== 'chapter' && values.granularity !== 'step') {
      throw new CaptureError('usage', `Unknown --granularity "${values.granularity}".`, 'Use --granularity chapter or --granularity step.');
    }
    granularity = values.granularity;
  }

  const rawOutputs = [values.out, ...(values.also ?? []).flatMap(item => item.split(',').map(s => s.trim()).filter(Boolean))];
  const outputs: OutputTarget[] = rawOutputs.map(file => ({ path: path.resolve(file), format: inferFormat(file) }));

  const conn = await resolveConnection({ folder: positionals[0], stateDir: values['state-dir'], url: values.url, projectId: values['project-id'] });

  const outcome = await captureReplay({
    baseUrl: conn.baseUrl,
    projectId: conn.projectId,
    projectName: conn.projectName,
    client: conn.client,
    conversationId: values.conversation,
    granularity,
    fromMs: parseOptionalInt(values.from, '--from'),
    toMs: parseOptionalInt(values.to, '--to'),
    panel: parsePanel(values.panel),
    chrome: parseChrome(values.chrome),
    viewport: values.viewport ? parseViewport(values.viewport) : undefined,
    dpr: values.dpr !== undefined ? parseDpr(values.dpr) : undefined,
    browser: values.browser,
    settleTimeoutMs: parseOptionalInt(values['settle-timeout'], '--settle-timeout'),
    outputs,
    width: parseOptionalInt(values.width, '--width'),
    fps: parseOptionalInt(values.fps, '--fps'),
    optimizeGif: !values['no-optimize'],
    keepFramesDir: values['keep-frames'],
    manifestPath: defaultManifestPath(values.out, Boolean(values['no-manifest']), values.manifest),
  });

  const lines = outcome.manifest.outputs.map(o =>
    `exported ${o.format.toUpperCase()}: ${o.path} (${o.width ?? '?'}x${o.height ?? '?'}${o.frames ? `, ${o.frames} frames` : ''}${o.durationSeconds ? `, ${o.durationSeconds}s` : ''}, ${(o.bytes / 1024).toFixed(1)} KB)${o.warning ? ` · ${o.warning}` : ''}`,
  );
  if (outcome.manifest.replay) {
    lines.unshift(`replayed conversation ${outcome.manifest.replay.conversationId} (${outcome.manifest.replay.granularity}, ${outcome.manifest.replay.points} moments)`);
  }
  if (outcome.manifest.partial) lines.push(`warning: ${outcome.manifest.partialReason ?? 'capture was partial'}`);
  if (outcome.manifestPath) lines.push(`manifest: ${outcome.manifestPath}`);

  printResult(
    Boolean(values.json),
    { ok: true, ...outcome.manifest, ...(outcome.manifestPath ? { manifest: outcome.manifestPath } : {}), ...(outcome.framesDir ? { framesDir: outcome.framesDir } : {}) },
    lines,
  );
  return 0;
}

export async function captureCli(args: string[]): Promise<number> {
  const sub = args[0];
  const wantsJson = args.includes('--json');
  try {
    if (!sub || sub === '-h' || sub === '--help') {
      process.stdout.write(captureUsage);
      return 0;
    }
    if (sub === 'doctor') return await runDoctor(args.slice(1));
    if (sub === 'shot') return await runShot(args.slice(1));
    if (sub === 'script') return await runScript(args.slice(1));
    if (sub === 'motion') return await runScript(args.slice(1), 'motion');
    if (sub === 'replay') return await runReplay(args.slice(1));
    throw new CaptureError('usage', `Unknown capture subcommand "${sub}".`, 'Use "rho capture shot", "rho capture script", "rho capture motion", "rho capture replay" or "rho capture doctor".');
  } catch (error) {
    const known = error instanceof CaptureError ? error : new CaptureError('failed', (error as Error)?.message ?? String(error), 'Inspect the error and run again.');
    const exitCode = known.kind === 'usage' ? 2 : 1;
    if (wantsJson) {
      process.stdout.write(JSON.stringify({ ok: false, error: { kind: known.kind, message: known.message, next: known.next } }, null, 2) + '\n');
    } else {
      process.stderr.write(`rho capture failed (${known.kind}): ${known.message}\nNext: ${known.next}\n`);
    }
    return exitCode;
  }
}
