import { uiLocale, uiText } from './i18n/messages.js';
import { type WorkNode, type Touch, type Claim, type Talk, type WorkLayers, talksOf } from '../src/work-layers.js';
import type { InquiryNode } from '../src/graph/map-notes.js';
import type { InquiryBinding } from '../src/graph/inquiry-binding.js';
import { leadAnswerExcerpt } from '../src/answer-board.js';
import type { IconName } from './icons.js';
import type { FileKind } from '../src/work-graph.js';
import { span } from './timeline-kinds.js';

// The project's work as one graph read at several levels (src/work-layers.ts). It opens on the
// lines of work: what was asked, what was made and what the notes conclude, each line after the
// lines it builds on. A line opens into its messages, a message into its activities, an activity
// into its recorded steps, and a step shows the record itself. Every level is made of the one
// below it, so a conclusion can be followed to the files it rests on and the steps that made
// them. Every session's whole record is read; what is drawn is what is open.

export const excerptAround = (text: string, q: string, max = 96) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = q ? clean.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (idx < 0 || clean.length <= max) return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
  const start = Math.max(0, idx - Math.floor(max * 0.35));
  const end = Math.min(clean.length, start + max);
  return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
};
export const plural = (n: number, one: Parameters<typeof uiText>[0], many = one + 's') =>
  n.toLocaleString(uiLocale()) + ' ' + (uiLocale() === 'zh-CN' || n === 1 ? uiText(one) : many);
export const levelLabel: Record<WorkNode['level'], string> = { get workspace() { return uiText("Workspace"); }, get line() { return uiText("Line of work"); }, get talk() { return uiText("Conversation"); }, get ask() { return uiText("Message"); }, get activity() { return uiText("Activity"); }, get step() { return uiText("Step"); } };
const activityIcon: Record<string, IconName> = { look: 'search', cells: 'braces', build: 'code', notes: 'document', answer: 'chat' };
export const stepIcon = (node: WorkNode): IconName => node.action === 'say' ? 'chat' : node.action === 'error' ? 'info' : node.action === 'read' ? 'eye' : node.action === 'edit' || node.action === 'write' ? 'pencil'
  : node.action === 'execute' ? 'run' : node.action === 'search' ? 'search' : node.record?.operation === 'kernel.run' ? 'braces' : 'tool';
export const workIcon = (node: WorkNode): IconName => node.level === 'line' ? 'workflow' : node.level === 'talk' ? (node.person ? 'code' : node.terminal ? 'monitor' : 'chat') : node.level === 'ask' ? (node.person ? 'code' : node.terminal ? 'monitor' : 'question') : node.level === 'activity' ? activityIcon[node.kind ?? ''] ?? 'tool' : stepIcon(node);
export const fileIcon = (category: FileKind): IconName => category === 'figures' ? 'image' : category === 'code' ? 'code' : category === 'notes' ? 'document' : category ? 'table' : 'file';
export const fileLabel = (category: FileKind) => ({ data: uiText("Data"), code: uiText("Script"), results: uiText("Result"), figures: uiText("Figure"), notes: uiText("Note") } as Record<string, string>)[category ?? ''] ?? uiText("File");
export const isPicture = (path: string) => /\.(png|jpe?g|svg)$/i.test(path);
const ended: Record<string, string> = { get completed() { return uiText("Answered"); }, get failed() { return uiText("Failed"); }, get stopped() { return uiText("Stopped"); }, get running() { return uiText("Working"); }, get unknown() { return uiText("Outcome unknown"); } };
// How an ask ended; commands typed in a terminal were not answered.
export const askEnd = (node: WorkNode) => node.person ? '' : node.terminal ? (node.state === 'running' ? uiText("Running") : '') : ended[node.state ?? ''] ?? node.state;
export const outcomes: Record<string, string> = { get returned() { return uiText("Returned"); }, get requested() { return uiText("Running"); }, get failed() { return uiText("Failed"); }, get rejected() { return uiText("Refused"); }, get unknown() { return uiText("Outcome unknown"); } };
export const grounds: Record<Claim['ground'], string> = { made: '', get named() { return uiText("No recorded step made the files it names"); }, get none() { return uiText("Names no file"); } };
export function fileAction(verb: Touch['verb']) {
  switch (verb) {
    case 'named': return uiText("Path mentioned");
    case 'changed': return uiText("Changed on disk");
    case 'concurrent_changed': return uiText("Concurrent change");
    case 'reported': return uiText("Reported result");
    case 'wrote': return uiText("Write");
    case 'edited': return uiText("Edited");
    case 'read': return uiText("Read");
    case 'removed': return uiText("Removed");
    case 'ran': return uiText("Ran");
  }
}

export const touchBasisNote = (t: { verb: string; basis: string; source?: string }) => {
  if (t.verb === 'concurrent_changed') return uiText("changed concurrently in another session");
  if (t.source === 'kernel-runtime') return uiText("observed in live session");
  if (t.source === 'script-ast') return uiText("named in script AST");
  if (t.source === 'kernel-static') return uiText("named in notebook code");
  if (t.basis === 'observed') return uiText("seen on disk");
  if (t.basis === 'named') return uiText("named in command");
  return '';
};
export function touchLabel(t: Touch) {
  const action = fileAction(t.verb);
  const note = touchBasisNote(t);
  if (!note || (t.verb === 'changed' && !t.source)) return action;
  return t.verb === 'named' || t.verb === 'concurrent_changed' ? note : action + ' · ' + note;
}

// A command's output opens at its end, where its result or error is.
export const atEnd = (element: HTMLElement | null) => { if (element) element.scrollTop = element.scrollHeight; };
// The Agent's answer in a sentence or two, as plain text (skipping routine chat openers).
export const gist = (markdown?: string) => {
  if (!markdown) return '';
  const source = leadAnswerExcerpt(markdown).excerpt;
  const plain = source.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`|]+/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
  return plain.slice(0, 220);
};
export const took = (node: WorkNode) => node.end > node.start ? span(node.end - node.start) : '';
export const dayOf = (at: number) => new Date(at).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' });
export const daysOf = (start: number, end: number) => !start ? '' : dayOf(start) === dayOf(end) ? dayOf(start) : dayOf(start) + ' – ' + (new Date(start).getMonth() === new Date(end).getMonth() && new Date(start).getFullYear() === new Date(end).getFullYear() ? new Date(end).getDate() : dayOf(end));
export const stepName = (node: WorkNode) =>
  node.level === 'step' && node.record?.tool?.startsWith('mcp.') && !node.record.detail
    ? node.record.tool
    : node.title;
// A line of work by name. One the notes do not name, held in several conversations, is named
// after the first of them and says how many more there are.
export const lineName = (node: WorkNode) => node.level === 'line' && !node.section && (node.conversations?.length ?? 0) > 1 ? uiText("{0} and {1} more", node.title, node.conversations!.length - 1) : node.title;

// What is chosen: a piece of work at any level, one conversation of a line of work, a file as one
// line of work stands to it, or a statement of the notes.
export type Target =
  | { kind: 'work'; node: WorkNode }
  | { kind: 'talk'; talk: Talk }
  | { kind: 'claim'; claim: Claim }
  | { kind: 'file'; path: string; line: string }
  | { kind: 'open-inquiry'; inquiry: InquiryNode; line: string };
export const talkId = (conversationId: string) => 't:' + conversationId;
export function targetOf(layers: WorkLayers, id: string | null, inquiry?: InquiryBinding | null): Target | null {
  if (!id) return null;
  const openSep = id.indexOf('|open|');
  if (openSep > 0 && inquiry) {
    const line = id.slice(0, openSep);
    const inqId = id.slice(openSep + 6);
    const found = inquiry.byLine.get(line)?.openQuestions.find(q => q.id === inqId);
    if (found && layers.nodes.has(line)) return { kind: 'open-inquiry', inquiry: found, line };
  }
  const node = layers.nodes.get(id);
  if (node && node.level !== 'talk') return { kind: 'work', node };
  if (id.startsWith('t:')) {
    for (const line of layers.nodes.get(layers.root)!.children) {
      const talk = talksOf(layers, line).find(t => (t.nodeId ?? talkId(t.id)) === id || talkId(t.id) === id);
      if (talk) return { kind: 'talk', talk };
    }
    return node ? { kind: 'work', node } : null;
  }
  const claim = layers.claims.find(c => c.id === id);
  if (claim) return { kind: 'claim', claim };
  const cut = id.indexOf('|');
  if (cut > 0) {
    const line = id.slice(0, cut);
    const filePath = id.slice(cut + 1);
    if (layers.nodes.has(line) || filePath.includes('.') || filePath.includes('/') || layers.artifacts.has(filePath)) {
      return { kind: 'file', line, path: filePath };
    }
  }
  return null;
}

export interface View { x: number; y: number; k: number }
export const zoomLimits = { min: 0.28, max: 1.25 };
// Below this zoom a card's text is too small to read; the graph opens no smaller than this.
export const readable = 0.76;
// An open line frame spans 4 columns; allow fitting it horizontally down to this readable scale.
export const frameReadable = 0.54;
// A graph too tall for one screen opens across the page from its top down to this zoom.
export const pageAt = 0.66;
// The whole graph is shown at once down to this zoom, where a card is still its name.
export const wholeAt = 0.3;

export interface SearchMatch {
  id: string;
  revealId: string;
  kind: 'line' | 'talk' | 'ask' | 'activity' | 'step' | 'file' | 'claim';
  title: string;
  snippet: string;
  lineTitle?: string;
}

export const searchKindLabel: Record<SearchMatch['kind'], string> = {
  get line() { return uiText("Line"); },
  get talk() { return uiText("Talk"); },
  get ask() { return uiText("Message"); },
  get activity() { return uiText("Activity"); },
  get step() { return uiText("Step"); },
  get file() { return uiText("File"); },
  get claim() { return uiText("Claim"); },
};
