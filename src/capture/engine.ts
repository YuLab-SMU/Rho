import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import type { RhoClient } from '../client.js';
import type { CompositionSummary } from '../browser.js';
import { regions, tabGroups } from '../shell-layout.js';
import { attachDiagnostics, buildHashFragment, buildTargetUrl, launchCaptureBrowser, parseDpr } from './browser.js';
import { encodeMedia, inferFormat, type OutputTarget } from './encode.js';
import { writeManifest } from './manifest.js';
import { buildReplayPlan } from './replay-plan.js';
import { waitForRhoSettled } from './settled.js';
import {
  CaptureError,
  captureLimits,
  type CaptureAddress,
  type CaptureChrome,
  type CaptureManifest,
  type CapturePage,
  type CapturePanel,
  type FrameEntry,
  type MotionMarker,
  type ReplayGranularity,
  type SettleExpectation,
  type SettleResult,
  type Storyboard,
  type StoryboardAction,
} from './types.js';

let activeCaptures = 0;

async function withCaptureSlot<T>(run: () => Promise<T>): Promise<T> {
  if (activeCaptures >= captureLimits.maxConcurrent) {
    throw new CaptureError(
      'busy',
      `Another capture is already running (maxConcurrent = ${captureLimits.maxConcurrent}).`,
      'Wait for the active capture to finish, then run again.',
    );
  }
  activeCaptures += 1;
  try {
    return await run();
  } finally {
    activeCaptures -= 1;
  }
}

export interface ShotOptions {
  baseUrl: string;
  projectId: string;
  projectName?: string;
  page?: CapturePage;
  workspace?: string;
  conversation?: string;
  panel?: CapturePanel;
  replayAt?: number | null;
  chrome?: CaptureChrome;
  view?: string;
  viewport?: [number, number];
  dpr?: number;
  browser?: string;
  browserInstance?: Browser;
  settleTimeoutMs?: number;
  out: string;
  manifestPath?: string;
  extraRedactPrefixes?: string[];
}

export interface ScriptOptions {
  baseUrl: string;
  projectId: string;
  projectName?: string;
  client?: Pick<RhoClient, 'call'>;
  storyboard: Storyboard;
  viewport?: [number, number];
  dpr?: number;
  chrome?: CaptureChrome;
  browser?: string;
  browserInstance?: Browser;
  settleTimeoutMs?: number;
  outputs: OutputTarget[];
  width?: number;
  fps?: number;
  optimizeGif?: boolean;
  keepFramesDir?: string;
  manifestPath?: string;
  extraRedactPrefixes?: string[];
}

export interface MotionOptions extends ScriptOptions {
  maxDurationMs?: number;
}

export interface ReplayOptions {
  baseUrl: string;
  projectId: string;
  projectName?: string;
  projectRoot?: string;
  client?: Pick<RhoClient, 'call'>;
  conversationId?: string;
  granularity?: ReplayGranularity;
  fromMs?: number;
  toMs?: number;
  includeFinalNow?: boolean;
  panel?: CapturePanel;
  chrome?: CaptureChrome;
  viewport?: [number, number];
  dpr?: number;
  browser?: string;
  browserInstance?: Browser;
  settleTimeoutMs?: number;
  outputs: OutputTarget[];
  width?: number;
  fps?: number;
  optimizeGif?: boolean;
  keepFramesDir?: string;
  manifestPath?: string;
  extraRedactPrefixes?: string[];
}

async function acquireCaptureBrowser(
  choice: string | undefined,
  shared?: Browser,
): Promise<{ browser: Browser; name: string; release: () => Promise<void> }> {
  if (shared) {
    return { browser: shared, name: choice ?? 'chrome', release: async () => {} };
  }
  const launched = await launchCaptureBrowser(choice ?? 'auto');
  return { ...launched, release: () => launched.browser.close() };
}

export interface CaptureOutcome {
  manifest: CaptureManifest;
  manifestPath?: string;
  framesDir?: string;
}

async function screenshotTarget(page: Page, dest: string, viewId?: string): Promise<void> {
  if (viewId) {
    const locator = page.locator(`[data-rho-view-id="${viewId.replace(/"/g, '\\"')}"]`).first();
    const visible = await locator.isVisible().catch(() => false);
    if (!visible) {
      throw new CaptureError(
        'failed',
        `Requested view "${viewId}" is not visible on screen.`,
        'Verify that the view ID exists in the active Studio workspace and is not hidden behind another tab.',
      );
    }
    await locator.screenshot({ path: dest });
    return;
  }
  await page.screenshot({ path: dest });
}

// Preflights split group invariants before calling `composition.apply` so storyboards get an
// immediate actionable usage error instead of waiting for a server round-trip.
function validateStoryboardCompositionNodes(stepName: string, nodes: Record<string, unknown>[]): void {
  for (const node of nodes) {
    if (node?.kind !== 'group') continue;
    const pres = node.presentation as { mode?: unknown; weights?: unknown } | undefined;
    if (!pres || typeof pres !== 'object' || pres.mode !== 'split') continue;
    const id = typeof node.id === 'string' ? node.id : '<group>';
    const children = Array.isArray(node.children) ? node.children : [];
    const weights = Array.isArray(pres.weights) ? pres.weights : [];
    if (children.length < 2) {
      throw new CaptureError(
        'usage',
        `Step "${stepName}" group "${id}" uses presentation.mode="split" with only ${children.length} child(ren).`,
        'A split presentation requires at least 2 child nodes and 2 weights. For a single-child group, omit "presentation" or place the 2+ child split group directly as rootId.',
      );
    }
    if (weights.length < 2 || weights.length !== children.length) {
      throw new CaptureError(
        'usage',
        `Step "${stepName}" group "${id}" provides ${weights.length} split weight(s) for ${children.length} child(ren).`,
        'Provide one positive weight per child (at least 2) when presentation.mode is "split".',
      );
    }
  }
}

async function summarizeCapturedStages(frames: FrameEntry[]) {
  const stages: CaptureManifest['stages'] = [];
  const emptyViews: Array<{ stage: string; viewId: string; component: string }> = [];
  const unchangedStages: string[] = [];
  let prevHash = '';
  for (const f of frames) {
    const bytes = await fs.readFile(f.file).catch(() => null);
    const frameSha256 = bytes ? createHash('sha256').update(bytes).digest('hex') : undefined;
    const identicalToPreviousStage = Boolean(f.index > 0 && frameSha256 && frameSha256 === prevHash);
    if (frameSha256) prevHash = frameSha256;
    if (identicalToPreviousStage) unchangedStages.push(f.name);
    for (const v of f.settle.visibleViews) {
      if (v.empty) emptyViews.push({ stage: f.name, viewId: v.id, component: v.component });
    }
    stages.push({
      index: f.index,
      name: f.name,
      holdMs: f.holdMs,
      settled: f.settle.settled,
      settledMs: f.settle.settledMs,
      page: f.settle.page,
      compositionId: f.settle.compositionId,
      compositionVersion: f.settle.compositionVersion,
      replayAt: f.settle.replayAt,
      unsettledViews: f.settle.unsettledViews,
      visibleViews: f.settle.visibleViews,
      ...(frameSha256 ? { frameSha256 } : {}),
      ...(f.index > 0 ? { identicalToPreviousStage } : {}),
    });
  }
  return { stages, emptyViews, unchangedStages };
}

// Replaces portable `{ documentPath: "path/to/file.R" }` bindings in storyboard view nodes with
// live document references resolved through `document.open`.
async function resolveCompositionNodes(
  client: Pick<RhoClient, 'call'>,
  projectId: string,
  nodes: Record<string, unknown>[],
  docCache: Map<string, string>,
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const rawNode of nodes) {
    const node = structuredClone(rawNode);
    const bindings = node.bindings;
    if (bindings && typeof bindings === 'object' && !Array.isArray(bindings)) {
      for (const [key, value] of Object.entries(bindings as Record<string, unknown>)) {
        if (value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { documentPath?: unknown }).documentPath === 'string') {
          const docPath = (value as { documentPath: string }).documentPath;
          let documentId = docCache.get(docPath);
          if (!documentId) {
            const opened = await client.call('document.open', { projectId, path: docPath }) as { id?: string; documentId?: string };
            documentId = opened.id ?? opened.documentId;
            if (!documentId) throw new CaptureError('failed', `document.open returned no documentId for "${docPath}".`, 'Check that the file exists inside the project.');
            docCache.set(docPath, documentId);
          }
          (bindings as Record<string, unknown>)[key] = { kind: 'live-document', documentId };
        }
      }
    }
    out.push(node);
  }
  return out;
}

interface SavedComposition {
  existed: boolean;
  compositionId: string;
  rootId?: string;
  nodes?: unknown[];
  version: number;
}

async function readCompositionSafe(client: Pick<RhoClient, 'call'>, projectId: string, compositionId: string): Promise<SavedComposition> {
  try {
    const comp = await client.call('composition.read', { projectId, compositionId }) as { version?: number; rootId?: string; nodes?: unknown[]; deleted?: boolean };
    if (comp && !comp.deleted && typeof comp.version === 'number') {
      return { existed: true, compositionId, rootId: comp.rootId, nodes: comp.nodes, version: comp.version };
    }
    return { existed: false, compositionId, version: typeof comp?.version === 'number' ? comp.version : 0 };
  } catch {
    return { existed: false, compositionId, version: 0 };
  }
}

interface ActionContext {
  page: Page;
  projectId: string;
  client?: Pick<RhoClient, 'call'>;
  currentAddress: CaptureAddress;
  savedCompositions: Map<string, SavedComposition>;
  compositionVersions: Map<string, number>;
  docCache: Map<string, string>;
}

async function executeStoryboardAction(
  ctx: ActionContext,
  stepIndex: number,
  stepName: string,
  action: StoryboardAction,
  stepExpect: SettleExpectation,
): Promise<void> {
  const { page, projectId, currentAddress, savedCompositions, compositionVersions, docCache } = ctx;
  if (action.kind === 'goto') {
    if (action.page !== undefined) currentAddress.page = action.page;
    if (action.workspace !== undefined) currentAddress.workspace = action.workspace;
    if (action.conversation !== undefined) currentAddress.conversation = action.conversation;
    if (action.panel !== undefined) currentAddress.panel = action.panel;
    if (action.replayAt !== undefined) currentAddress.replayAt = action.replayAt;
    if (action.chrome !== undefined) currentAddress.chrome = action.chrome;
    const nextHash = buildHashFragment(currentAddress);
    await page.evaluate(h => { location.hash = h; }, nextHash);
    if (currentAddress.page && !stepExpect.page) stepExpect.page = currentAddress.page;
    if (currentAddress.workspace && !stepExpect.compositionId) stepExpect.compositionId = currentAddress.workspace;
    if (currentAddress.replayAt !== undefined && currentAddress.replayAt !== null && stepExpect.replayAt === undefined) {
      stepExpect.replayAt = currentAddress.replayAt;
    }
  } else if (action.kind === 'composition') {
    const client = ctx.client!;
    const compositionId = action.compositionId ?? currentAddress.workspace ?? 'workspace';
    if (!savedCompositions.has(compositionId)) {
      const baseline = await readCompositionSafe(client, projectId, compositionId);
      savedCompositions.set(compositionId, baseline);
      compositionVersions.set(compositionId, baseline.version);
    }
    const expectedVersion = compositionVersions.get(compositionId) ?? 0;
    let operations: Record<string, unknown>[];
    let expectedViewIds: string[] | undefined;
    let expectedMinViews: number | undefined;
    if (action.operations) {
      for (const op of action.operations) {
        if (Array.isArray((op as { nodes?: unknown }).nodes)) {
          validateStoryboardCompositionNodes(stepName, (op as { nodes: Record<string, unknown>[] }).nodes);
        }
      }
      operations = action.operations;
    } else if (action.rootId && Array.isArray(action.nodes)) {
      validateStoryboardCompositionNodes(stepName, action.nodes);
      const resolvedNodes = await resolveCompositionNodes(client, projectId, action.nodes, docCache);
      operations = [{ op: 'replace', rootId: action.rootId, nodes: resolvedNodes }];
      const views = resolvedNodes.filter(n => n.kind === 'view' && typeof n.id === 'string');
      const parsedRegion = regions({
        compositionId,
        version: expectedVersion + 1,
        rootId: action.rootId,
        nodes: resolvedNodes,
        views,
      } as unknown as CompositionSummary);
      const groups = parsedRegion ? tabGroups(parsedRegion) : [];
      if (groups.length > 0) {
        expectedMinViews = groups.length;
        // Single-view panes are guaranteed visible; multi-tab panes show only their active tab.
        const guaranteed = groups.filter(g => g.views.length === 1).map(g => g.views[0]!);
        if (guaranteed.length > 0) expectedViewIds = guaranteed;
      }
    } else {
      throw new CaptureError('usage', `Step "${stepName}" composition action needs either "operations" or ("rootId" + "nodes").`, 'Fix the storyboard step definition.');
    }
    const applied = await client.call('composition.apply', {
      projectId,
      compositionId,
      expectedVersion,
      changeId: `cap-${stepIndex + 1}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      operations: operations as never,
    }) as { version?: number };
    const nextVersion = typeof applied?.version === 'number' ? applied.version : expectedVersion + 1;
    compositionVersions.set(compositionId, nextVersion);
    if (!stepExpect.compositionId) stepExpect.compositionId = compositionId;
    if (stepExpect.compositionVersion === undefined) stepExpect.compositionVersion = nextVersion;
    if (stepExpect.minViews === undefined && expectedMinViews !== undefined) stepExpect.minViews = expectedMinViews;
    if (!stepExpect.viewIds && expectedViewIds?.length) stepExpect.viewIds = expectedViewIds;
  } else if (action.kind === 'api') {
    await ctx.client!.call(action.method as never, { projectId, ...(action.input ?? {}) } as never);
  } else if (action.kind === 'click') {
    if (action.role) {
      await page.getByRole(action.role as never, action.name ? { name: action.name, exact: true } : undefined).first().click();
    } else if (action.selector) {
      await page.locator(action.selector).first().click();
    } else {
      throw new CaptureError('usage', `Step "${stepName}" click action requires "selector" or "role".`, 'Provide selector or role in the storyboard step.');
    }
  } else if (action.kind === 'press') {
    if (action.selector) await page.locator(action.selector).first().press(action.key);
    else await page.keyboard.press(action.key);
  } else if (action.kind === 'hover') {
    await page.locator(action.selector).first().hover();
  } else if (action.kind === 'type') {
    if (action.selector) await page.locator(action.selector).first().click();
    const delay = Math.min(Math.max(0, action.delayMs ?? 20), 200);
    await page.keyboard.type(action.text, { delay });
  } else if (action.kind === 'drag') {
    const fromBox = await page.locator(action.from).first().boundingBox();
    if (!fromBox) {
      throw new CaptureError('failed', `Step "${stepName}" drag source "${action.from}" is not visible.`, 'Check that the drag source selector is rendered before dragging.');
    }
    const startX = fromBox.x + fromBox.width / 2;
    const startY = fromBox.y + fromBox.height / 2;
    let endX = startX + (action.dx ?? 0);
    let endY = startY + (action.dy ?? 0);
    if (action.to) {
      const toBox = await page.locator(action.to).first().boundingBox();
      if (!toBox) {
        throw new CaptureError('failed', `Step "${stepName}" drag target "${action.to}" is not visible.`, 'Check that the drag target selector is rendered before dragging.');
      }
      endX = toBox.x + toBox.width / 2;
      endY = toBox.y + toBox.height / 2;
    }
    const steps = Math.max(4, Math.min(action.steps ?? 16, 60));
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps });
    await page.mouse.up();
  } else if (action.kind === 'scroll') {
    if (action.selector) {
      const box = await page.locator(action.selector).first().boundingBox();
      if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    }
    await page.mouse.wheel(action.dx ?? 0, action.dy ?? 240);
  } else if (action.kind === 'wait') {
    const bounded = Math.min(Math.max(0, action.ms), captureLimits.settleTimeoutMs);
    await page.waitForTimeout(bounded);
  }
}

async function restoreSavedCompositions(
  client: Pick<RhoClient, 'call'> | undefined,
  projectId: string,
  savedCompositions: Map<string, SavedComposition>,
  compositionVersions: Map<string, number>,
): Promise<void> {
  if (!client) return;
  for (const [compositionId, baseline] of savedCompositions.entries()) {
    const currentVersion = compositionVersions.get(compositionId) ?? baseline.version;
    try {
      if (baseline.existed && baseline.rootId && Array.isArray(baseline.nodes)) {
        await client.call('composition.apply', {
          projectId,
          compositionId,
          expectedVersion: currentVersion,
          changeId: `cap-restore-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          operations: [{ op: 'replace', rootId: baseline.rootId, nodes: baseline.nodes }] as never,
        });
      } else if (!baseline.existed) {
        await client.call('composition.delete', {
          projectId,
          compositionId,
          expectedVersion: currentVersion,
          changeId: `cap-cleanup-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        });
      }
    } catch {
      // Restoration is best-effort; never mask the capture outcome or throw during cleanup.
    }
  }
}

export async function captureShot(options: ShotOptions): Promise<CaptureOutcome> {
  return withCaptureSlot(async () => {
    const [width, height] = options.viewport ?? [1440, 880];
    const dpr = parseDpr(options.dpr ?? 2);
    const chrome: CaptureChrome = options.chrome ?? 'full';
    const settleTimeoutMs = options.settleTimeoutMs ?? captureLimits.settleTimeoutMs;
    const format = inferFormat(options.out);
    if (format !== 'png') {
      throw new CaptureError('usage', `capture shot only writes PNG images (got ${format}).`, 'Use a .png output path, or use "rho capture script" for GIF/MP4.');
    }

    const address: CaptureAddress = {
      projectId: options.projectId,
      page: options.page ?? (options.workspace ? 'studio' : 'overview'),
      workspace: options.workspace,
      conversation: options.conversation,
      panel: options.panel,
      replayAt: options.replayAt,
      chrome,
    };
    const targetUrl = buildTargetUrl(options.baseUrl, address);
    const expect: SettleExpectation = {
      projectId: options.projectId,
      page: address.page,
      ...(options.workspace ? { compositionId: options.workspace } : {}),
      ...(options.replayAt !== undefined && options.replayAt !== null ? { replayAt: options.replayAt } : {}),
      ...(options.view ? { viewIds: [options.view] } : {}),
    };

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-shot-'));
    const { browser, name: browserName, release: releaseBrowser } = await acquireCaptureBrowser(options.browser, options.browserInstance);
    try {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
      await context.addInitScript(() => { (window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer = true; });
      try {
        const page = await context.newPage();
        const getDiagnostics = attachDiagnostics(page);
        try {
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (error) {
          throw new CaptureError('unreachable', `Could not open ${options.baseUrl}: ${(error as Error).message}`, 'Verify that Rho is running and reachable at this address.');
        }

        const settle = await waitForRhoSettled(page, expect, settleTimeoutMs);
        const frameFile = path.join(tempDir, 'frame-0001.png');
        await screenshotTarget(page, frameFile, options.view);

        const frame: FrameEntry = { index: 0, name: options.view ? `view:${options.view}` : address.page ?? 'shot', file: frameFile, holdMs: 1000, settle };
        const outputs = await encodeMedia([frame], [{ path: options.out, format: 'png' }]);
        const stageSummary = await summarizeCapturedStages([frame]);
        const baseDiag = getDiagnostics();
        const manifest: CaptureManifest = {
          tool: 'rho-capture',
          schemaVersion: 1,
          mode: 'shot',
          capturedAt: new Date().toISOString(),
          browser: browserName,
          viewport: { width, height, dpr },
          chrome,
          project: { id: options.projectId, ...(options.projectName ? { name: options.projectName } : {}) },
          partial: !settle.settled,
          ...(!settle.settled && settle.reason ? { partialReason: settle.reason } : {}),
          stages: stageSummary.stages,
          outputs,
          diagnostics: {
            ...baseDiag,
            ...(stageSummary.emptyViews.length ? { emptyViews: stageSummary.emptyViews } : {}),
          },
        };
        const manifestPath = options.manifestPath ? await writeManifest(options.manifestPath, manifest, options.extraRedactPrefixes) : undefined;
        return { manifest, manifestPath };
      } finally {
        await context.close();
      }
    } finally {
      await releaseBrowser();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
}

export async function captureStoryboard(options: ScriptOptions): Promise<CaptureOutcome> {
  return withCaptureSlot(async () => {
    const sb = options.storyboard;
    if (!Array.isArray(sb.steps) || sb.steps.length === 0) {
      throw new CaptureError('usage', 'Storyboard must contain a non-empty "steps" array.', 'Add at least one step to the storyboard JSON.');
    }
    if (sb.steps.length > captureLimits.maxSteps) {
      throw new CaptureError('limit', `Storyboard has ${sb.steps.length} steps, exceeding maxSteps (${captureLimits.maxSteps}).`, 'Split or trim the storyboard so it stays within maxSteps.');
    }

    const [width, height] = options.viewport ?? sb.viewport ?? [1440, 880];
    const dpr = parseDpr(options.dpr ?? sb.dpr ?? 2);
    const chrome: CaptureChrome = options.chrome ?? sb.chrome ?? 'full';
    const settleTimeoutMs = options.settleTimeoutMs ?? captureLimits.settleTimeoutMs;

    const needsClient = sb.steps.some(step => step.action?.kind === 'composition' || step.action?.kind === 'api');
    if (needsClient && !options.client) {
      throw new CaptureError('usage', 'This storyboard invokes Rho API operations, which requires a Rho client connection.', 'Run against a running Rho service (--project or --state-dir) so connection.json is available.');
    }

    const currentAddress: CaptureAddress = {
      projectId: options.projectId,
      page: sb.page ?? (sb.workspace ? 'studio' : 'overview'),
      workspace: sb.workspace,
      conversation: sb.conversation,
      panel: sb.panel,
      chrome,
    };

    const framesDir = options.keepFramesDir
      ? path.resolve(options.keepFramesDir)
      : await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-frames-'));
    await fs.mkdir(framesDir, { recursive: true });

    const savedCompositions = new Map<string, SavedComposition>();
    const compositionVersions = new Map<string, number>();
    const docCache = new Map<string, string>();
    const frames: FrameEntry[] = [];
    let partial = false;
    let partialReason: string | undefined;

    const { browser, name: browserName, release: releaseBrowser } = await acquireCaptureBrowser(options.browser, options.browserInstance);
    try {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
      await context.addInitScript(() => { (window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer = true; });
      try {
        const page = await context.newPage();
        const getDiagnostics = attachDiagnostics(page);

        // Pre-apply the very first step if it is a composition step with capture: false, OR navigate first.
        const initialUrl = buildTargetUrl(options.baseUrl, currentAddress);
        try {
          await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (error) {
          throw new CaptureError('unreachable', `Could not open ${options.baseUrl}: ${(error as Error).message}`, 'Verify that Rho is running and reachable at this address.');
        }

        // Wait for initial shell connection before executing steps.
        await waitForRhoSettled(page, { projectId: options.projectId, page: currentAddress.page }, settleTimeoutMs);

        const actionCtx: ActionContext = {
          page,
          projectId: options.projectId,
          client: options.client,
          currentAddress,
          savedCompositions,
          compositionVersions,
          docCache,
        };

        let totalHoldMs = 0;
        for (let i = 0; i < sb.steps.length; i += 1) {
          const step = sb.steps[i]!;
          const stepName = step.name ?? `step-${i + 1}`;
          const isLast = i === sb.steps.length - 1;
          const stepExpect: SettleExpectation = { projectId: options.projectId, ...(step.expect ?? {}) };
          const action: StoryboardAction | undefined = step.action;

          if (action) {
            await executeStoryboardAction(actionCtx, i, stepName, action, stepExpect);
          }

          if (step.capture === false) continue;

          const holdMs = step.holdMs ?? (isLast ? captureLimits.defaultEndHoldMs : captureLimits.defaultHoldMs);
          if (totalHoldMs + holdMs > captureLimits.maxDurationMs) {
            partial = true;
            partialReason = `Reached maxDurationMs (${captureLimits.maxDurationMs} ms) at step "${stepName}"; remaining steps were omitted.`;
            break;
          }

          const settle = await waitForRhoSettled(page, stepExpect, settleTimeoutMs);
          if (!settle.settled) {
            partial = true;
            partialReason = partialReason ?? `Step "${stepName}" did not settle within ${settleTimeoutMs} ms: ${settle.reason ?? 'unknown'}`;
          }

          const frameFile = path.join(framesDir, `frame-${String(frames.length + 1).padStart(4, '0')}.png`);
          await screenshotTarget(page, frameFile, step.view);
          frames.push({ index: frames.length, name: stepName, file: frameFile, holdMs, settle });
          totalHoldMs += holdMs;
        }

        const outputs = await encodeMedia(frames, options.outputs, {
          width: options.width,
          fps: options.fps,
          optimizeGif: options.optimizeGif,
        });

        const stageSummary = await summarizeCapturedStages(frames);
        const baseDiag = getDiagnostics();
        const manifest: CaptureManifest = {
          tool: 'rho-capture',
          schemaVersion: 1,
          mode: 'script',
          capturedAt: new Date().toISOString(),
          browser: browserName,
          viewport: { width, height, dpr },
          chrome,
          project: { id: options.projectId, ...(options.projectName ? { name: options.projectName } : {}) },
          partial,
          ...(partialReason ? { partialReason } : {}),
          stages: stageSummary.stages,
          outputs,
          diagnostics: {
            ...baseDiag,
            ...(stageSummary.emptyViews.length ? { emptyViews: stageSummary.emptyViews } : {}),
            ...(stageSummary.unchangedStages.length ? { unchangedStages: stageSummary.unchangedStages } : {}),
          },
        };

        const manifestPath = options.manifestPath ? await writeManifest(options.manifestPath, manifest, options.extraRedactPrefixes) : undefined;
        return { manifest, manifestPath, ...(options.keepFramesDir ? { framesDir } : {}) };
      } finally {
        await context.close();
      }
    } finally {
      await releaseBrowser();
      if (sb.restoreComposition) {
        await restoreSavedCompositions(options.client, options.projectId, savedCompositions, compositionVersions);
      }
      if (!options.keepFramesDir) {
        await fs.rm(framesDir, { recursive: true, force: true });
      }
    }
  });
}

// Mode B (Live Motion Capture): records real browser compositor frames via Chromium CDP
// Page.startScreencast starting only after the initial screen (and any setup steps with
// capture: false) have settled, so t = 0.000s never contains a blank or loading shell.
export async function captureMotion(options: MotionOptions): Promise<CaptureOutcome> {
  return withCaptureSlot(async () => {
    const sb = options.storyboard;
    if (!Array.isArray(sb.steps) || sb.steps.length === 0) {
      throw new CaptureError('usage', 'Motion storyboard must contain a non-empty "steps" array.', 'Add at least one step to the storyboard JSON.');
    }
    if (sb.steps.length > captureLimits.maxSteps) {
      throw new CaptureError('limit', `Storyboard has ${sb.steps.length} steps, exceeding maxSteps (${captureLimits.maxSteps}).`, 'Split or trim the storyboard so it stays within maxSteps.');
    }

    const [width, height] = options.viewport ?? sb.viewport ?? [1440, 880];
    const dpr = parseDpr(options.dpr ?? sb.dpr ?? 2);
    const chrome: CaptureChrome = options.chrome ?? sb.chrome ?? 'full';
    const settleTimeoutMs = options.settleTimeoutMs ?? captureLimits.settleTimeoutMs;
    const requestedMaxDuration = options.maxDurationMs ?? sb.maxDurationMs ?? captureLimits.maxDurationMs;
    const effectiveMaxDurationMs = Math.min(Math.max(500, requestedMaxDuration), captureLimits.maxDurationMs);

    const needsClient = sb.steps.some(step => step.action?.kind === 'composition' || step.action?.kind === 'api');
    if (needsClient && !options.client) {
      throw new CaptureError('usage', 'This storyboard invokes Rho API operations, which requires a Rho client connection.', 'Run against a running Rho service (--project or --state-dir) so connection.json is available.');
    }

    const currentAddress: CaptureAddress = {
      projectId: options.projectId,
      page: sb.page ?? (sb.workspace ? 'studio' : 'overview'),
      workspace: sb.workspace,
      conversation: sb.conversation,
      panel: sb.panel,
      chrome,
    };

    const framesDir = options.keepFramesDir
      ? path.resolve(options.keepFramesDir)
      : await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-motion-'));
    await fs.mkdir(framesDir, { recursive: true });

    const savedCompositions = new Map<string, SavedComposition>();
    const compositionVersions = new Map<string, number>();
    const docCache = new Map<string, string>();
    let partial = false;
    let partialReason: string | undefined;

    const { browser, name: browserName, release: releaseBrowser } = await acquireCaptureBrowser(options.browser, options.browserInstance);
    try {
      // Allow real transitions/motion for Mode B live capture.
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'no-preference' });
      await context.addInitScript(() => { (window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer = true; });
      try {
        const page = await context.newPage();
        const getDiagnostics = attachDiagnostics(page);

        const initialUrl = buildTargetUrl(options.baseUrl, currentAddress);
        try {
          await page.goto(initialUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (error) {
          throw new CaptureError('unreachable', `Could not open ${options.baseUrl}: ${(error as Error).message}`, 'Verify that Rho is running and reachable at this address.');
        }

        const initialExpect: SettleExpectation = {
          projectId: options.projectId,
          page: currentAddress.page,
          ...(currentAddress.workspace ? { compositionId: currentAddress.workspace } : {}),
        };
        let baselineSettle = await waitForRhoSettled(page, initialExpect, settleTimeoutMs);

        const actionCtx: ActionContext = {
          page,
          projectId: options.projectId,
          client: options.client,
          currentAddress,
          savedCompositions,
          compositionVersions,
          docCache,
        };

        // Run any leading setup steps (capture: false) BEFORE starting CDP screencast
        // so t = 0.000s begins on a settled, ready workspace.
        let firstRecordedIndex = 0;
        while (firstRecordedIndex < sb.steps.length && sb.steps[firstRecordedIndex]!.capture === false) {
          const setupStep = sb.steps[firstRecordedIndex]!;
          const setupName = setupStep.name ?? `setup-${firstRecordedIndex + 1}`;
          const setupExpect: SettleExpectation = { projectId: options.projectId, ...(setupStep.expect ?? {}) };
          if (setupStep.action) {
            await executeStoryboardAction(actionCtx, firstRecordedIndex, setupName, setupStep.action, setupExpect);
          }
          baselineSettle = await waitForRhoSettled(page, setupExpect, settleTimeoutMs);
          firstRecordedIndex += 1;
        }
        if (!baselineSettle.settled) {
          partial = true;
          partialReason = `Initial motion frame did not settle within ${settleTimeoutMs} ms: ${baselineSettle.reason ?? 'unknown'}`;
        }

        const cdp = await context.newCDPSession(page);
        const rawFrames: Array<{ file: string; atMs: number }> = [];
        const pendingWrites: Promise<void>[] = [];
        let startWallMs = 0;
        let stopped = false;
        let firstFrameResolve: (() => void) | null = null;
        const firstFrameReady = new Promise<void>(resolve => { firstFrameResolve = resolve; });

        cdp.on('Page.screencastFrame', (evt: { data: string; sessionId: number; metadata?: { timestamp?: number } }) => {
          void cdp.send('Page.screencastFrameAck', { sessionId: evt.sessionId }).catch(() => {});
          if (stopped) return;
          const nowMs = Date.now();
          if (startWallMs === 0) startWallMs = nowMs;
          const atMs = Math.max(0, nowMs - startWallMs);
          if (atMs > effectiveMaxDurationMs) {
            partial = true;
            partialReason = partialReason ?? `Reached maxDurationMs (${effectiveMaxDurationMs} ms) during live motion capture.`;
            stopped = true;
            return;
          }
          if (rawFrames.length >= captureLimits.maxMotionFrames) {
            partial = true;
            partialReason = partialReason ?? `Reached maxMotionFrames (${captureLimits.maxMotionFrames}) during live motion capture.`;
            stopped = true;
            return;
          }
          const index = rawFrames.length + 1;
          const file = path.join(framesDir, `frame-${String(index).padStart(4, '0')}.png`);
          rawFrames.push({ file, atMs });
          const bytes = Buffer.from(evt.data, 'base64');
          pendingWrites.push(fs.writeFile(file, bytes));
          if (firstFrameResolve) {
            const resolve = firstFrameResolve;
            firstFrameResolve = null;
            resolve();
          }
        });

        await cdp.send('Page.startScreencast', {
          format: 'png',
          everyNthFrame: 1,
          maxWidth: Math.round(width * dpr),
          maxHeight: Math.round(height * dpr),
        });

        // Wait briefly for Chromium's initial settled compositor frame before starting actions.
        await Promise.race([
          firstFrameReady,
          page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))).then(() => page.waitForTimeout(250)),
        ]);
        if (startWallMs === 0) startWallMs = Date.now();

        const markers: MotionMarker[] = [];
        const stages: Array<{ index: number; name: string; holdMs: number; settle: SettleResult }> = [];

        for (let i = firstRecordedIndex; i < sb.steps.length; i += 1) {
          const elapsed = Date.now() - startWallMs;
          if (stopped || elapsed >= effectiveMaxDurationMs) {
            partial = true;
            partialReason = partialReason ?? `Reached maxDurationMs (${effectiveMaxDurationMs} ms) at step "${sb.steps[i]!.name ?? `step-${i + 1}`}".`;
            break;
          }
          const step = sb.steps[i]!;
          const stepName = step.name ?? `step-${i + 1}`;
          const isLast = i === sb.steps.length - 1;
          const stepExpect: SettleExpectation = { projectId: options.projectId, ...(step.expect ?? {}) };
          const stepStartAt = Math.max(0, Date.now() - startWallMs);
          markers.push({ name: stepName, atMs: stepStartAt });

          if (step.action) {
            await executeStoryboardAction(actionCtx, i, stepName, step.action, stepExpect);
          }

          let stepSettle = baselineSettle;
          const needsSettle = Boolean(step.expect) || step.action?.kind === 'goto' || step.action?.kind === 'composition';
          if (needsSettle) {
            const remaining = Math.max(200, Math.min(settleTimeoutMs, effectiveMaxDurationMs - (Date.now() - startWallMs)));
            stepSettle = await waitForRhoSettled(page, stepExpect, remaining);
            if (!stepSettle.settled) {
              partial = true;
              partialReason = partialReason ?? `Motion step "${stepName}" did not settle within ${remaining} ms: ${stepSettle.reason ?? 'unknown'}`;
            }
          }

          const requestedHold = step.holdMs ?? (isLast ? 800 : 300);
          const remainingForHold = Math.max(0, effectiveMaxDurationMs - (Date.now() - startWallMs));
          const actualHold = Math.min(requestedHold, remainingForHold);
          if (actualHold > 0) {
            await page.waitForTimeout(actualHold);
          }
          // Nudge one compositor paint at step end so the settled end state is captured cleanly.
          await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => r())));

          stages.push({
            index: stages.length,
            name: stepName,
            holdMs: Math.max(1, Math.round(Date.now() - startWallMs - stepStartAt)),
            settle: stepSettle,
          });
        }

        const endWallMs = Date.now();
        stopped = true;
        await cdp.send('Page.stopScreencast').catch(() => {});
        await cdp.detach().catch(() => {});
        await Promise.all(pendingWrites);

        // If the page never produced a screencast compositor frame (e.g. entirely static step),
        // fall back to a single lossless settled screenshot at t = 0.
        if (rawFrames.length === 0) {
          const fallbackFile = path.join(framesDir, 'frame-0001.png');
          await page.screenshot({ path: fallbackFile });
          rawFrames.push({ file: fallbackFile, atMs: 0 });
        }

        const totalElapsedMs = Math.max(200, Math.min(endWallMs - startWallMs, effectiveMaxDurationMs));
        const frames: FrameEntry[] = rawFrames.map((rf, idx) => {
          const nextAt = idx + 1 < rawFrames.length ? rawFrames[idx + 1]!.atMs : totalElapsedMs;
          const holdMs = idx + 1 < rawFrames.length
            ? Math.max(16, nextAt - rf.atMs)
            : Math.max(200, nextAt - rf.atMs);
          return {
            index: idx,
            name: `frame-${idx + 1}`,
            file: rf.file,
            holdMs,
            settle: baselineSettle,
          };
        });

        const outputs = await encodeMedia(frames, options.outputs, {
          width: options.width,
          fps: options.fps ?? 15,
          optimizeGif: options.optimizeGif,
        });

        const manifest: CaptureManifest = {
          tool: 'rho-capture',
          schemaVersion: 1,
          mode: 'motion',
          capturedAt: new Date().toISOString(),
          browser: browserName,
          viewport: { width, height, dpr },
          chrome,
          project: { id: options.projectId, ...(options.projectName ? { name: options.projectName } : {}) },
          markers,
          partial,
          ...(partialReason ? { partialReason } : {}),
          stages: stages.map(s => ({
            index: s.index,
            name: s.name,
            holdMs: s.holdMs,
            settled: s.settle.settled,
            settledMs: s.settle.settledMs,
            page: s.settle.page,
            compositionId: s.settle.compositionId,
            compositionVersion: s.settle.compositionVersion,
            replayAt: s.settle.replayAt,
            unsettledViews: s.settle.unsettledViews,
          })),
          outputs,
          diagnostics: getDiagnostics(),
        };

        const manifestPath = options.manifestPath ? await writeManifest(options.manifestPath, manifest, options.extraRedactPrefixes) : undefined;
        return { manifest, manifestPath, ...(options.keepFramesDir ? { framesDir } : {}) };
      } finally {
        await context.close();
      }
    } finally {
      await releaseBrowser();
      if (sb.restoreComposition) {
        await restoreSavedCompositions(options.client, options.projectId, savedCompositions, compositionVersions);
      }
      if (!options.keepFramesDir) {
        await fs.rm(framesDir, { recursive: true, force: true });
      }
    }
  });
}

// Mode C (Replay-to-Media): replays a recorded conversation strictly read-only by driving
// ProcessStudio's replayAt timestamps in-place via location.hash, without starting R/Python/Core.
export async function captureReplay(options: ReplayOptions): Promise<CaptureOutcome> {
  return withCaptureSlot(async () => {
    const [width, height] = options.viewport ?? [1440, 880];
    const dpr = parseDpr(options.dpr ?? 2);
    const chrome: CaptureChrome = options.chrome ?? 'full';
    const panel: CapturePanel = options.panel ?? 'agent';
    const settleTimeoutMs = options.settleTimeoutMs ?? captureLimits.settleTimeoutMs;

    const framesDir = options.keepFramesDir
      ? path.resolve(options.keepFramesDir)
      : await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-replay-'));
    await fs.mkdir(framesDir, { recursive: true });

    const { browser, name: browserName, release: releaseBrowser } = await acquireCaptureBrowser(options.browser, options.browserInstance);
    try {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
      await context.addInitScript(() => { (window as unknown as { __rhoVisualRenderer?: boolean }).__rhoVisualRenderer = true; });
      try {
        const page = await context.newPage();
        const getDiagnostics = attachDiagnostics(page);

        const seedUrl = buildTargetUrl(options.baseUrl, {
          projectId: options.projectId,
          page: 'overview',
          chrome,
        });
        try {
          await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (error) {
          throw new CaptureError('unreachable', `Could not open ${options.baseUrl}: ${(error as Error).message}`, 'Verify that Rho is running and reachable at this address.');
        }
        await waitForRhoSettled(page, { projectId: options.projectId, page: 'overview' }, settleTimeoutMs);

        // Read conversation history through the same-origin local browser tab (`browser:local`),
        // preserving Rho's local-person scope boundary without loosening server authorization.
        const pageClient: Pick<RhoClient, 'call'> = {
          call: (async (method: string, input: Record<string, unknown>) => {
            const reply = await page.evaluate(async ([m, body]) => {
              const res = await fetch('/api/v2/' + m, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
              });
              return res.json();
            }, [method, input] as const) as { ok?: boolean; value?: unknown; error?: { kind?: string; message?: string } };
            if (!reply?.ok) {
              throw Object.assign(new Error(reply?.error?.message ?? `${method} failed.`), { error: reply?.error });
            }
            return reply.value;
          }) as RhoClient['call'],
        };

        const plan = await buildReplayPlan({
          client: pageClient,
          projectId: options.projectId,
          projectRoot: options.projectRoot,
          conversationId: options.conversationId,
          granularity: options.granularity,
          fromMs: options.fromMs,
          toMs: options.toMs,
          includeFinalNow: options.includeFinalNow,
        });

        const compositionId = 'conversation-' + plan.conversationId;
        const effectivePanel = options.panel ?? (plan.conversationId.startsWith('notebook:') ? 'none' : 'agent');
        const frames: FrameEntry[] = [];
        let partial = plan.omittedPoints > 0;
        let partialReason: string | undefined = plan.omittedPoints > 0
          ? `Sampled ${plan.points.length} replay moments (${plan.omittedPoints} omitted under maxSteps=${captureLimits.maxSteps}).`
          : undefined;

        let totalHoldMs = 0;
        for (let i = 0; i < plan.points.length; i += 1) {
          const point = plan.points[i]!;
          if (totalHoldMs + point.holdMs > captureLimits.maxDurationMs) {
            partial = true;
            partialReason = `Reached maxDurationMs (${captureLimits.maxDurationMs} ms) at replay step ${i + 1}; remaining moments were omitted.`;
            break;
          }
          const nextHash = buildHashFragment({
            projectId: options.projectId,
            page: 'studio',
            conversation: plan.conversationId,
            panel: effectivePanel,
            replayAt: point.at,
            chrome,
          });
          await page.evaluate(h => { location.hash = h; }, nextHash);

          const settle = await waitForRhoSettled(page, {
            projectId: options.projectId,
            page: 'studio',
            compositionId,
            replayAt: point.at,
          }, settleTimeoutMs);
          if (!settle.settled) {
            partial = true;
            partialReason = partialReason ?? `Replay moment "${point.name}" did not settle within ${settleTimeoutMs} ms: ${settle.reason ?? 'unknown'}`;
          }

          const frameFile = path.join(framesDir, `frame-${String(frames.length + 1).padStart(4, '0')}.png`);
          await screenshotTarget(page, frameFile);
          frames.push({ index: frames.length, name: point.name, file: frameFile, holdMs: point.holdMs, settle });
          totalHoldMs += point.holdMs;
        }

        const outputs = await encodeMedia(frames, options.outputs, {
          width: options.width,
          fps: options.fps,
          optimizeGif: options.optimizeGif,
        });

        const stageSummary = await summarizeCapturedStages(frames);
        const baseDiag = getDiagnostics();
        const manifest: CaptureManifest = {
          tool: 'rho-capture',
          schemaVersion: 1,
          mode: 'replay',
          capturedAt: new Date().toISOString(),
          browser: browserName,
          viewport: { width, height, dpr },
          chrome,
          project: { id: options.projectId, ...(options.projectName ? { name: options.projectName } : {}) },
          replay: {
            conversationId: plan.conversationId,
            granularity: plan.granularity,
            points: frames.length,
            omittedPoints: plan.omittedPoints,
          },
          partial,
          ...(partialReason ? { partialReason } : {}),
          stages: stageSummary.stages,
          outputs,
          diagnostics: {
            ...baseDiag,
            ...(stageSummary.emptyViews.length ? { emptyViews: stageSummary.emptyViews } : {}),
            ...(stageSummary.unchangedStages.length ? { unchangedStages: stageSummary.unchangedStages } : {}),
          },
        };

        const manifestPath = options.manifestPath ? await writeManifest(options.manifestPath, manifest, options.extraRedactPrefixes) : undefined;
        return { manifest, manifestPath, ...(options.keepFramesDir ? { framesDir } : {}) };
      } finally {
        await context.close();
      }
    } finally {
      await releaseBrowser();
      if (!options.keepFramesDir) {
        await fs.rm(framesDir, { recursive: true, force: true });
      }
    }
  });
}
