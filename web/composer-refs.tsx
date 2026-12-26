import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LiveValues } from '@rho-workspace/plugin-kernel/ui-light';
import type { ProjectFile } from './sources.js';
import { Icon, type IconName } from './icons.js';
import { isImeComposing, useImeGuard } from './platform.js';

export type ContextRefKind = 'file' | 'variable' | 'server' | 'conversation' | 'attached-file';

export interface ContextRefItem {
  id: string;
  kind: ContextRefKind;
  label: string;
  sublabel?: string;
  /** Project-relative file path (clickable to open in Studio) or remote path. */
  path?: string;
  /** Optional inline text excerpt for dropped/picked external files. */
  content?: string;
  /** Bytes for external dropped files. */
  bytes?: number;
  /** Short badge (e.g. R data.frame, Server, Chat). */
  badge?: string;
}

export interface AtTrigger {
  from: number;
  to: number;
  query: string;
}

export interface RemotePlaceRef {
  placeId: string;
  label?: string;
  remoteRoot?: string;
  host?: string;
}

export interface ConversationRefSource {
  id: string;
  title: string;
  meta: string;
}

const MAX_ATTACH_TEXT_BYTES = 48 * 1024;
const MAX_STASH_ENTRIES = 20;
const STASH_KEY = 'rho.composer.stash.v1';

export interface StashEntry {
  id: string;
  text: string;
  at: number;
}

export function loadStash(): StashEntry[] {
  try {
    const raw = localStorage.getItem(STASH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is StashEntry => Boolean(x && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.at === 'number')).slice(0, MAX_STASH_ENTRIES);
  } catch {
    return [];
  }
}

export function saveStash(entries: StashEntry[]): void {
  try {
    localStorage.setItem(STASH_KEY, JSON.stringify(entries.slice(0, MAX_STASH_ENTRIES)));
  } catch { /* ignore quota errors */ }
}

/** Detect an active `@query` reference trigger at the caret (line start or after whitespace/punctuation). */
export function detectAtTrigger(text: string, caret: number): AtTrigger | null {
  const safe = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safe);
  const match = /(?:^|[\s([{\u3000-\u303F\uFF00-\uFFEF])@([^\s@\n]{0,80})$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const from = safe - query.length - 1;
  return { from, to: safe, query };
}

/** Remove an active `@query` token when a reference chip is picked from the picker. */
export function stripAtTrigger(text: string, trigger: AtTrigger): { nextValue: string; nextCaret: number } {
  const before = text.slice(0, trigger.from);
  const after = text.slice(trigger.to);
  const nextValue = (before + after).replace(/[ \t]{2,}/g, ' ');
  return { nextValue, nextCaret: Math.min(trigger.from, nextValue.length) };
}

export function refIconName(ref: ContextRefItem): IconName {
  if (ref.kind === 'variable') return 'braces';
  if (ref.kind === 'server') return 'server';
  if (ref.kind === 'conversation') return 'chat';
  const name = (ref.path ?? ref.label).toLowerCase();
  if (/\.(csv|tsv|xlsx|xls|parquet|rds|rda|rdata|h5ad?)$/i.test(name)) return 'table';
  if (/\.(png|jpe?g|svg|gif|webp|pdf)$/i.test(name)) return 'image';
  if (/\.(r|rmd|qmd|py|ipynb|sh|bash|zsh|ts|tsx|js|jsx|sql|rs|go|cpp|c|h|json|ya?ml|toml)$/i.test(name)) return 'code';
  if (/\.(md|markdown|txt|rst|tex|bib|docx|html)$/i.test(name)) return 'document';
  return 'file';
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Build live, searchable `@` reference candidates from project files, live variables, remote places, and conversations. */
export function buildContextRefCandidates(opts: {
  files?: readonly ProjectFile[];
  values?: LiveValues | null;
  remotePlaces?: readonly RemotePlaceRef[];
  conversations?: readonly ConversationRefSource[];
  currentConversationId?: string | null;
  query: string;
}): ContextRefItem[] {
  const rawQ = opts.query.trim().toLowerCase();
  let filterKind: ContextRefKind | null = null;
  let q = rawQ;
  const colon = rawQ.indexOf(':');
  if (colon > 0) {
    const prefix = rawQ.slice(0, colon);
    if (prefix === 'file' || prefix === 'files') { filterKind = 'file'; q = rawQ.slice(colon + 1).trim(); }
    else if (prefix === 'var' || prefix === 'vars' || prefix === 'variable') { filterKind = 'variable'; q = rawQ.slice(colon + 1).trim(); }
    else if (prefix === 'server' || prefix === 'remote') { filterKind = 'server'; q = rawQ.slice(colon + 1).trim(); }
    else if (prefix === 'chat' || prefix === 'conv' || prefix === 'thread') { filterKind = 'conversation'; q = rawQ.slice(colon + 1).trim(); }
  }
  const words = q.split(/\s+/).filter(Boolean);
  const matches = (haystack: string) => words.every(w => haystack.toLowerCase().includes(w));
  const out: ContextRefItem[] = [];

  if (!filterKind || filterKind === 'file') {
    const fileItems = (opts.files ?? []).filter(f => f.kind === 'file' && !f.hidden);
    let added = 0;
    for (const f of fileItems) {
      if (words.length && !matches(f.path + ' ' + (f.category ?? ''))) continue;
      const base = f.path.split('/').at(-1) ?? f.path;
      const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
      out.push({
        id: 'file:' + f.path,
        kind: 'file',
        label: base,
        sublabel: dir || f.path,
        path: f.path,
        badge: f.category ?? 'file',
      });
      if (++added >= (filterKind ? 30 : 12)) break;
    }
  }

  if (!filterKind || filterKind === 'variable') {
    let added = 0;
    for (const session of opts.values?.sessions ?? []) {
      const lang = session.language === 'r' ? 'R' : 'Python';
      for (const v of session.variables) {
        if (words.length && !matches(`${v.name} ${v.type} ${lang} ${v.summary ?? ''}`)) continue;
        out.push({
          id: `var:${session.notebook ?? ''}:${session.language}:${v.name}`,
          kind: 'variable',
          label: v.name,
          sublabel: [v.type, v.size, v.summary].filter(Boolean).join(' · '),
          badge: uiText("{0} var", lang),
        });
        if (++added >= (filterKind ? 24 : 8)) break;
      }
    }
  }

  if (!filterKind || filterKind === 'server') {
    for (const place of opts.remotePlaces ?? []) {
      const label = place.label || place.placeId;
      if (words.length && !matches(`${label} ${place.placeId} ${place.remoteRoot ?? ''} ${place.host ?? ''}`)) continue;
      out.push({
        id: 'server:' + place.placeId,
        kind: 'server',
        label,
        sublabel: place.remoteRoot || place.host || place.placeId,
        path: place.remoteRoot,
        badge: 'server',
      });
    }
  }

  if (!filterKind || filterKind === 'conversation') {
    let added = 0;
    for (const c of opts.conversations ?? []) {
      if (c.id === opts.currentConversationId) continue;
      if (words.length && !matches(`${c.title} ${c.meta}`)) continue;
      out.push({
        id: 'conv:' + c.id,
        kind: 'conversation',
        label: c.title,
        sublabel: c.meta,
        badge: 'chat',
      });
      if (++added >= (filterKind ? 16 : 6)) break;
    }
  }

  return out;
}

/** Read dropped/picked browser File objects into ContextRefItems (matches project files by name or attaches safe text snippet). */
export async function readDroppedFilesToRefs(fileList: FileList | readonly File[], projectFiles?: readonly ProjectFile[]): Promise<ContextRefItem[]> {
  const arr = Array.from(fileList).slice(0, 8);
  const out: ContextRefItem[] = [];
  for (const file of arr) {
    const matched = projectFiles?.find(pf => pf.kind === 'file' && (pf.path === file.name || pf.path.endsWith('/' + file.name)));
    if (matched) {
      out.push({
        id: 'file:' + matched.path,
        kind: 'file',
        label: matched.path.split('/').at(-1) ?? matched.path,
        sublabel: matched.path,
        path: matched.path,
        badge: matched.category ?? 'file',
      });
      continue;
    }
    const isTextLike = file.type.startsWith('text/')
      || /\.(r|rmd|qmd|py|ipynb|md|markdown|txt|csv|tsv|json|ya?ml|toml|sql|sh|bash|zsh|ts|tsx|js|jsx|html|css|xml|bed|gff3?|gtf|vcf|fasta|fa|nwk|log)$/i.test(file.name);
    let content: string | undefined;
    if (isTextLike && file.size <= MAX_ATTACH_TEXT_BYTES) {
      try { content = await file.text(); } catch { /* leave as metadata ref */ }
    } else if (isTextLike && file.size > MAX_ATTACH_TEXT_BYTES) {
      try {
        const slice = await file.slice(0, MAX_ATTACH_TEXT_BYTES).text();
        content = slice + `\n… [truncated at ${formatBytesCompact(MAX_ATTACH_TEXT_BYTES)} of ${formatBytesCompact(file.size)}]`;
      } catch { /* ignore */ }
    }
    out.push({
      id: `attached:${file.name}:${file.size}:${file.lastModified}`,
      kind: 'attached-file',
      label: file.name,
      sublabel: formatBytesCompact(file.size),
      bytes: file.size,
      content,
      badge: content ? 'attached' : 'file',
    });
  }
  return out;
}

export interface ReplyQuote {
  author: string;
  excerpt: string;
  turnId?: string;
}

/** Compose final message text cleanly with optional reply quote and attached `@` context references. */
export function buildMessagePayload(rawText: string, refs: readonly ContextRefItem[], quote: ReplyQuote | null): string {
  const sections: string[] = [];
  if (quote && quote.excerpt.trim()) {
    const lines = quote.excerpt.trim().split('\n').slice(0, 8).map(l => `> ${l}`).join('\n');
    sections.push(`Replying to ${quote.author}:\n${lines}`);
  }
  if (refs.length > 0) {
    const refLines: string[] = [];
    const inlineSnippets: string[] = [];
    for (const ref of refs) {
      if (ref.kind === 'file') refLines.push(`- File: \`${ref.path ?? ref.label}\``);
      else if (ref.kind === 'variable') refLines.push(`- Live variable (${ref.badge ?? 'session'}): \`${ref.label}\`${ref.sublabel ? ` (${ref.sublabel})` : ''}`);
      else if (ref.kind === 'server') refLines.push(`- Remote server \`${ref.label}\`${ref.path ? ` (\`${ref.path}\`)` : ''}`);
      else if (ref.kind === 'conversation') refLines.push(`- Prior conversation: "${ref.label}"`);
      else if (ref.kind === 'attached-file') {
        if (ref.content) {
          const ext = ref.label.split('.').at(-1)?.toLowerCase() ?? '';
          inlineSnippets.push(`Attached file \`${ref.label}\` (${ref.sublabel ?? ''}):\n\`\`\`${ext}\n${ref.content}\n\`\`\``);
        } else {
          refLines.push(`- Attached file: \`${ref.label}\`${ref.sublabel ? ` (${ref.sublabel})` : ''}`);
        }
      }
    }
    if (refLines.length) sections.push(`Context references:\n${refLines.join('\n')}`);
    if (inlineSnippets.length) sections.push(inlineSnippets.join('\n\n'));
  }
  const body = rawText.trim();
  if (body) sections.push(body);
  return sections.join('\n\n');
}

const groupLabels: Record<ContextRefKind, string> = {
  get file() { return getLanguage().t.projectFiles; },
  get variable() { return uiText("Live variables"); },
  get server() { return uiText("Remote servers"); },
  get conversation() { return getLanguage().t.conversations; },
  get 'attached-file'() { return uiText("Attached"); },
};

/** Anchored Alma-style `@` Context Reference Picker popover. */
export function ContextRefPopover({ open, anchor, mode, items, activeIndex, search, selectedIds, onSearch, onHover, onSelect, onClose }: {
  open: boolean;
  anchor: HTMLElement | null;
  mode: 'trigger' | 'picker';
  items: readonly ContextRefItem[];
  activeIndex: number;
  search: string;
  selectedIds: ReadonlySet<string>;
  onSearch: (q: string) => void;
  onHover: (idx: number) => void;
  onSelect: (item: ContextRefItem) => void;
  onClose: (refocus: boolean) => void;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ime = useImeGuard();
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) { setPos(null); return; }
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const width = Math.min(440, Math.max(260, r.width), window.innerWidth - 24);
      const left = Math.max(12, Math.min(r.left, window.innerWidth - width - 12));
      const bottom = Math.max(12, window.innerHeight - r.top + 8);
      setPos({ left, bottom, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchor]);

  useEffect(() => {
    if (!open) return;
    if (mode === 'picker') requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popRef.current?.contains(target) || anchor?.contains(target)) return;
      onClose(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose(true);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, mode, anchor, onClose]);

  useEffect(() => {
    if (!open) return;
    const el = popRef.current?.querySelector<HTMLElement>(`[data-ref-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  if (!open || !pos) return null;

  // Preserve visual section groupings while maintaining flat activeIndex navigation.
  const sections: Array<{ kind: ContextRefKind; entries: Array<{ item: ContextRefItem; idx: number }> }> = [];
  items.forEach((item, idx) => {
    const last = sections.at(-1);
    if (last && last.kind === item.kind) last.entries.push({ item, idx });
    else sections.push({ kind: item.kind, entries: [{ item, idx }] });
  });

  const body = (
    <div
      ref={popRef}
      className="composer-ac-pop composer-ref-pop"
      role="dialog"
      aria-label={uiText("Reference project context")}
      style={{ position: 'fixed', left: pos.left, bottom: pos.bottom, width: pos.width }}
    >
      <div className="composer-ac-head">
        <span className="composer-ac-title"><Icon name="at" size={12} />{uiText("Reference Context")}</span>
        <span className="composer-ac-hint"><code>file:</code> <code>var:</code> <code>server:</code></span>
      </div>
      {mode === 'picker' && (
        <div className="composer-ac-search">
          <Icon name="search" size={13} />
          <input
            ref={searchRef}
            type="text"
            value={search}
            placeholder={uiText("Filter files, variables, servers, chats…")}
            aria-label={uiText("Filter context references")}
            spellCheck={false}
            autoComplete="off"
            onChange={e => onSearch(e.target.value)}
            {...ime.bind}
            onKeyDown={e => {
              if (ime.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
              if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); onHover((activeIndex + 1) % items.length); }
              else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); onHover((activeIndex - 1 + items.length) % items.length); }
              else if (e.key === 'Enter' && items[activeIndex]) { e.preventDefault(); onSelect(items[activeIndex]!); }
            }}
          />
          {search && <button type="button" className="icon-button composer-ac-clear" aria-label={uiText("Clear filter")} onClick={() => onSearch('')}><Icon name="close" size={12} /></button>}
        </div>
      )}
      <div className="composer-ac-list" role="listbox" aria-label={uiText("Context references")}>
        {sections.length > 0 ? sections.map(sec => (
          <div key={sec.kind} className="ref-pop-group">
            <div className="ref-pop-group-label">{groupLabels[sec.kind]}</div>
            {sec.entries.map(({ item, idx }) => {
              const picked = selectedIds.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === activeIndex}
                  data-ref-idx={idx}
                  className={'composer-ac-item' + (idx === activeIndex ? ' active' : '') + (picked ? ' is-picked' : '')}
                  onMouseEnter={() => onHover(idx)}
                  onMouseDown={e => { e.preventDefault(); onSelect(item); }}
                >
                  <span className={'composer-ac-icon' + (item.kind === 'variable' ? ' kind-skill' : '')}>
                    <Icon name={refIconName(item)} size={13} />
                  </span>
                  <span className="composer-ac-body">
                    <span className="composer-ac-row">
                      <span className="composer-ac-token">{item.label}</span>
                      {picked && <span className="composer-ac-badge scope-project">{uiText("Added")}</span>}
                      {!picked && item.badge && <span className="composer-ac-badge">{item.badge}</span>}
                    </span>
                    {item.sublabel && <span className="composer-ac-desc">{item.sublabel}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        )) : (
          <p className="composer-ac-empty">{uiText("No matching files, live variables, servers, or conversations.")}</p>
        )}
      </div>
      <div className="composer-ac-foot">
        <span>{items.length} {uiText("item")}{items.length === 1 ? '' : 's'}</span>
        <span>{uiText("↑↓ navigate · Enter add · Esc close")}</span>
      </div>
    </div>
  );

  return createPortal(body, document.body);
}
