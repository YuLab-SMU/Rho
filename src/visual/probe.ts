import type { Page } from 'playwright-core';
import { extractVisualTreeInBrowser, type ProbeOptions } from './dom-probe.js';
import { sanitizeAndBoundTree } from './session-store.js';
import { visualLimits, type VisualTree } from './types.js';

export { extractVisualTreeInBrowser, type ProbeOptions };

export async function probeVisualPage(
  page: Page,
  options: ProbeOptions = {},
  extraRedactPrefixes: string[] = [],
  maxTreeBytes: number = visualLimits.maxTreeBytes,
): Promise<VisualTree> {
  const raw = await page.evaluate(extractVisualTreeInBrowser, options);
  return sanitizeAndBoundTree(raw, maxTreeBytes, extraRedactPrefixes);
}
