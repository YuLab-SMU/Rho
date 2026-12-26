export { uiLocale } from '@rho-workspace/plugin-contracts/ui-language';
import { formatLabel, setPluginMessages } from '@rho-workspace/plugin-contracts/ui-language';
import type { WorkbenchMessage } from './en.js';

// These larger catalogs include the lazy workspace and plugin panels. Keep
// them out of the initial home chunk and update both owners in the same turn.
function loadChinese() {
  return Promise.all([import('./workbench-zh-CN.js'), import('@rho-workspace/plugin-contracts/zh-CN')]);
}
type Chinese = Awaited<ReturnType<typeof loadChinese>>;
let pending: Promise<Chinese> | undefined;
let active: Chinese | undefined;

export function prepareChinese() {
  return pending ??= loadChinese().catch(error => { pending = undefined; throw error; });
}

export function selectMessages(catalogs?: Chinese) {
  active = catalogs;
  setPluginMessages(catalogs?.[1].zhCN);
}

// Only translate the declared copy of the selected extension. Never guess at
// the language or meaning of another author's manifest, source or HTML.
export function extensionText(id: unknown, source = ''): string {
  const entries: Record<string, Record<string, string>> | undefined = active?.[1].extensionLabels;
  if (typeof id !== 'string' || !entries || !Object.hasOwn(entries, id)) return source;
  const labels = entries[id]!;
  return Object.hasOwn(labels, source) ? labels[source]! : source;
}

export function uiText(source: WorkbenchMessage, ...values: unknown[]): string {
  return formatLabel(active?.[0].zhCN[source] ?? source, values);
}

// English inflection is never appended to a translated count.
export function pluralSuffix(n: number) {
  return active || n === 1 ? '' : 's';
}
