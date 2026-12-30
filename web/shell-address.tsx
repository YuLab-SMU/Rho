import { getLanguage } from './i18n/index.js';
import type { BrowserConnection } from '../src/browser.js';
import type { Section, SourceRow } from './project.js';

export const sessionKey = 'rho.browser.session.v1', projectKey = 'rho.browser.project.v1';
export const validHashPages = new Set(['overview', 'studio', 'graph', 'skills', 'review', 'agent', 'settings', 'console', 'notebook', 'rho-skills', 'files', 'plugins', 'processes']);
const extraHashPages = new Set(['mcp']);
export interface HashAddress {
  project: string | null;
  page: string | null;
  workspace: string | null;
  conversation: string | null;
  panel: 'none' | 'agent' | 'notes' | null;
  replayAt: number | null;
  chrome: 'full' | 'stage' | 'companion';
  win: string | null;
  views: string[] | null;
  view: string | null;
  note: string | null;
  lines: string | null;
}
export function parseAddress(hash = location.hash): HashAddress {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const rawPage = params.get('page');
  const rawPanel = params.get('panel');
  const rawReplayAt = params.get('replayAt');
  const rawWorkspace = params.get('workspace');
  const rawChrome = params.get('chrome');
  const rawWin = params.get('win');
  const rawViews = params.get('views');
  const rawView = params.get('view');
  const rawNote = params.get('note');
  const rawLines = params.get('lines');
  const parsedViews = rawViews
    ? rawViews.split(',').map(s => s.trim()).filter(s => /^[A-Za-z0-9._:@-]{1,128}$/.test(s)).slice(0, 32)
    : null;
  return {
    project: params.get('project'),
    page: rawPage && (validHashPages.has(rawPage) || extraHashPages.has(rawPage)) ? rawPage : null,
    workspace: rawWorkspace && /^[A-Za-z0-9._:@-]{1,128}$/.test(rawWorkspace) ? rawWorkspace : null,
    conversation: params.get('conversation'),
    panel: rawPanel === 'none' || rawPanel === 'agent' || rawPanel === 'notes' ? rawPanel : null,
    replayAt: rawReplayAt !== null && /^\d+$/.test(rawReplayAt) ? Number(rawReplayAt) : null,
    chrome: rawChrome === 'companion' ? 'companion' : rawChrome === 'stage' ? 'stage' : 'full',
    win: rawWin && /^[A-Za-z0-9._-]{4,64}$/.test(rawWin) ? rawWin : null,
    views: parsedViews && parsedViews.length ? parsedViews : null,
    view: rawView && /^[A-Za-z0-9._:@-]{1,128}$/.test(rawView) ? rawView : null,
    note: rawNote && /^[A-Za-z0-9._:@-]{1,128}$/.test(rawNote) ? rawNote : null,
    lines: rawLines && /^[1-9][0-9]{0,5}(?:-[1-9][0-9]{0,5})?$/.test(rawLines) ? rawLines : null,
  };
}
// Addresses identify retained records, never credentials or an instruction to run work.
export function address(
  projectId?: string | null,
  conversationId?: string | null,
  route?: { page?: string; workspace?: string; view?: string; panel?: HashAddress['panel'] },
) {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (projectId) fragment.set('project', projectId);
  else {
    fragment.delete('project'); fragment.delete('page'); fragment.delete('workspace');
    fragment.delete('view'); fragment.delete('panel'); fragment.delete('replayAt');
    fragment.delete('note'); fragment.delete('lines');
  }
  if (route) {
    const nextPage = route.page ?? 'studio';
    fragment.set('page', nextPage);
    for (const field of ['workspace', 'view', 'replayAt', 'note', 'lines']) fragment.delete(field);
    if (nextPage === 'studio') {
      if (route.workspace) fragment.set('workspace', route.workspace);
      if (route.view) fragment.set('view', route.view);
    }
    if (route.panel) fragment.set('panel', route.panel);
  }
  if (projectId && conversationId) fragment.set('conversation', conversationId); else fragment.delete('conversation');
  url.hash = fragment.toString();
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
// A save can settle after navigation. Remove only the closed view in this exact
// project and workspace, preserving panel, conversation and window parameters.
export function clearClosedView(project: string, workspace: string, ids: readonly string[]) {
  const url = new URL(location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const view = hash.get('view');
  if (!view || !ids.includes(view) || hash.get('project') !== project || hash.get('workspace') !== workspace) return;
  hash.delete('view');
  url.hash = hash.toString();
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}
// The service records that person as `browser:local`; naming it here lets owners tell their own
// changes and undo from another tab's.
export const localConnection: BrowserConnection = { url: location.origin, principalId: 'browser:local' };
export function restoreSession(): BrowserConnection | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null');
    return saved && saved.url === location.origin && /^[a-f0-9]{64}$/.test(saved.token) && Date.parse(saved.expiresAt) > Date.now() && Array.isArray(saved.methods) ? saved : null;
  } catch { return null; }
}
export function humanError(error: unknown) {
  // A request that never reached the service says so, not in the browser's own words.
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return getLanguage().t.noAnswer;
  return error instanceof Error ? error.message : getLanguage().t.unconfirmed;
}
// Only a rejected credential ends this tab's access; scope and network failures keep it.
export function accessEnded(error: unknown) { const e = error as { kind?: string; error?: { kind?: string } } | null; return (e?.error?.kind ?? e?.kind) === 'unauthorized'; }
export function clock(date: Date, seconds = false) { return date.toLocaleTimeString(getLanguage().locale, { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23' }); }
export function until(iso: string) {
  const at = new Date(iso), next = new Date(), today = next.toDateString(); next.setDate(next.getDate() + 1);
  const { t, locale } = getLanguage();
  if (at.toDateString() === today) return t.todayAt(clock(at));
  if (at.toDateString() === next.toDateString()) return t.tomorrowAt(clock(at));
  return t.dateAt(at.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }), clock(at));
}
// Keep the original failure until render so changing language while offline
// updates the explanation without making a new request.
export type ReadFailure = { cause: unknown } | { browserOffline: true } | null;
export function readFailureText(failure: ReadFailure) {
  if (!failure) return '';
  return 'cause' in failure ? humanError(failure.cause) : getLanguage().t.noNetwork;
}
export type Phase = 'connecting' | 'live' | 'offline';
// Where the person was in a project: switching back from the projects list returns there.
export interface Place { screen: 'project' | 'plugins'; overview: boolean; section: Section; category: SourceRow; shownFile: { row: SourceRow; key: string } | null; compositionId: string; pluginId: string }
