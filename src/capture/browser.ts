import type { Browser, Page } from 'playwright-core';
import { CaptureError, captureLimits, type BrowserDiagnostics, type CaptureAddress } from './types.js';

const firstLine = (error: unknown) => String((error as Error)?.message ?? error).split('\n')[0]!.slice(0, 300);

export function parseViewport(text: string): [number, number] {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(text.trim());
  const width = match ? Number(match[1]) : 0;
  const height = match ? Number(match[2]) : 0;
  if (!match || width < captureLimits.minWidth || width > captureLimits.maxWidth || height < captureLimits.minHeight || height > captureLimits.maxHeight) {
    throw new CaptureError(
      'usage',
      `Viewport "${text}" is outside allowed bounds (${captureLimits.minWidth}..${captureLimits.maxWidth} x ${captureLimits.minHeight}..${captureLimits.maxHeight}).`,
      'Pass a viewport such as --viewport 1440x880.',
    );
  }
  return [width, height];
}

export function parseDpr(value: unknown): number {
  const dpr = Number(value);
  if (!Number.isFinite(dpr) || dpr < 1 || dpr > captureLimits.maxDpr) {
    throw new CaptureError(
      'usage',
      `Device scale factor "${String(value)}" must be between 1 and ${captureLimits.maxDpr}.`,
      'Pass --dpr 1 or --dpr 2.',
    );
  }
  return dpr;
}

// Strip credentials, query strings and fragments before placing a URL in logs or manifests.
export function sanitizeUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

export function buildHashFragment(address: CaptureAddress): string {
  const params = new URLSearchParams();
  params.set('project', address.projectId);
  if (address.page) params.set('page', address.page);
  if (address.workspace) params.set('workspace', address.workspace);
  if (address.conversation) params.set('conversation', address.conversation);
  if (address.panel) params.set('panel', address.panel);
  if (address.replayAt !== undefined && address.replayAt !== null) params.set('replayAt', String(Math.floor(address.replayAt)));
  if (address.chrome === 'stage') params.set('chrome', 'stage');
  if (address.view) params.set('view', address.view);
  if (address.note) params.set('note', address.note);
  if (address.lines) params.set('lines', address.lines);
  return '#' + params.toString();
}

export function buildTargetUrl(baseUrl: string, address: CaptureAddress): string {
  const url = new URL(baseUrl);
  url.hash = buildHashFragment(address);
  return url.href;
}

export async function launchCaptureBrowser(choice = 'auto'): Promise<{ browser: Browser; name: string }> {
  const { chromium } = await import('playwright-core');
  const names = choice === 'auto' ? ['chrome', 'msedge', 'chromium'] : [choice];
  const attempts: string[] = [];
  for (const name of names) {
    const options: { headless: boolean; channel?: string; executablePath?: string } = { headless: true };
    if (name === 'chrome' || name === 'msedge') options.channel = name;
    else if (name !== 'chromium') options.executablePath = name;
    try {
      const browser = await chromium.launch(options);
      return { browser, name };
    } catch (error) {
      attempts.push(`${name}: ${firstLine(error)}`);
    }
  }
  throw new CaptureError(
    'browser_missing',
    `No Chromium-based browser could be started. ${attempts.join(' | ')}`,
    'Install Google Chrome or Microsoft Edge, or pass --browser with the executable path of a Chromium-based browser.',
  );
}

export function attachDiagnostics(page: Page): () => BrowserDiagnostics {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const httpErrors = new Map<string, { status: number; url: string }>();

  page.on('pageerror', error => {
    if (pageErrors.length < 20) pageErrors.push(firstLine(error));
  });
  page.on('console', message => {
    if (message.type() === 'error' && consoleErrors.length < 20) {
      consoleErrors.push(message.text().slice(0, 300));
    }
  });
  page.on('response', response => {
    if (response.status() < 400) return;
    const clean = sanitizeUrl(response.url());
    const key = `${response.status()} ${clean}`;
    httpErrors.set(key, { status: response.status(), url: clean });
  });

  return () => ({
    pageErrors: [...pageErrors],
    consoleErrors: [...consoleErrors],
    httpErrors: [...httpErrors.values()].slice(0, 20),
    httpErrorsTotal: httpErrors.size,
  });
}
