import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import type { Scene } from '../src/layers-layout.js';
import { ancestors, lineFiles, shownAs, type WorkLayers, type WorkNode } from '../src/work-layers.js';
import { kindOf } from './sources.js';
import { lineName, type SearchMatch, excerptAround, fileLabel } from './graph-text.js';
import { searchGraphServer, type ServerGraphSearchHit } from './use-graph-projection.js';

export function useGraphSearch(client: BrowserClient, projectId: string,
  serverProj: { graphReadSupported: boolean; revision: string },
  layers: WorkLayers, lines: WorkNode[], scene: Scene, open: Set<string>) {
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchCursor, setSearchCursor] = useState(0);
  const [serverHits, setServerHits] = useState<{ query: string; hits: ServerGraphSearchHit[] } | null>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = query.trim();
    setSearchCursor(0);
    if (!q || !serverProj.graphReadSupported) { setServerHits(null); return; }
    let alive = true;
    const timer = setTimeout(() => {
      searchGraphServer(client, projectId, q, 30)
        .then(res => { if (alive) setServerHits({ query: q, hits: res.hits }); })
        .catch(() => { if (alive) setServerHits(null); });
    }, 110);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, client, projectId, serverProj.graphReadSupported, serverProj.revision]);

  useEffect(() => {
    if (!searchFocused) return;
    const onDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) setSearchFocused(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [searchFocused]);

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const has = (...texts: Array<string | undefined | null>) => texts.some(t => t?.toLowerCase().includes(q));
    const shown = new Set<string>();
    const matches: SearchMatch[] = [];
    const seenReveal = new Set<string>();
    const lineTitleOf = (id?: string | null) => {
      if (!id) return undefined;
      const anc = ancestors(layers, id).find(a => layers.nodes.get(a)?.level === 'line');
      return anc ? lineName(layers.nodes.get(anc)!) : undefined;
    };
    const fileRevealOf = (filePath: string) => {
      const owner = lines.find(l => {
        const lf = lineFiles(layers, l.id);
        return lf.made.some(f => f.path === filePath) || lf.used.some(f => f.path === filePath);
      }) ?? lines.find(l => layers.claims.some(c => c.line === l.id && c.paths.includes(filePath)));
      return owner ? owner.id + '|' + filePath : null;
    };
    const pushMatch = (m: SearchMatch) => {
      if (seenReveal.has(m.revealId)) return;
      seenReveal.add(m.revealId);
      matches.push(m);
    };

    // 1. Prefer server MiniSearch + FTS5 ranked hits (CJK bigrams, code tokens, command output!)
    if (serverHits && serverHits.query.toLowerCase() === q) {
      for (const h of serverHits.hits) {
        if (h.kind === 'file') {
          const revealId = fileRevealOf(h.path ?? h.id);
          if (!revealId) continue;
          const lid = revealId.slice(0, revealId.indexOf('|'));
          shown.add(open.has(lid) ? revealId : lid);
          pushMatch({ id: h.id, revealId, kind: 'file', title: h.path ?? h.title, snippet: h.snippet, lineTitle: lineName(layers.nodes.get(lid)!) });
        } else if (h.kind === 'claim') {
          const claim = layers.claims.find(c => c.id === h.id);
          if (!claim) continue;
          shown.add(open.has(claim.line) ? claim.id : claim.line);
          pushMatch({ id: claim.id, revealId: claim.id, kind: 'claim', title: claim.text, snippet: claim.paths.join(', '), lineTitle: lineName(layers.nodes.get(claim.line)!) });
        } else if (layers.nodes.has(h.id)) {
          const node = layers.nodes.get(h.id)!;
          shown.add(shownAs(layers, node.id, open));
          pushMatch({ id: node.id, revealId: node.id, kind: h.kind, title: node.level === 'line' ? lineName(node) : node.title, snippet: excerptAround(h.snippet, q, 92), lineTitle: node.level === 'line' ? undefined : lineTitleOf(node.id) });
        }
      }
    }

    // 2. Instant local fallback / supplement across all claims, nodes, command outputs, and files
    for (const c of layers.claims) {
      if (has(c.text, ...c.paths)) {
        shown.add(open.has(c.line) ? c.id : c.line);
        pushMatch({ id: c.id, revealId: c.id, kind: 'claim', title: c.text, snippet: c.paths.join(', '), lineTitle: lineName(layers.nodes.get(c.line)!) });
      }
    }
    for (const node of layers.nodes.values()) {
      if (node.level === 'workspace') continue;
      if (has(node.title, node.said, node.text, node.answer, node.record?.detail, node.record?.text, node.run?.command, node.run?.output?.text, node.record?.output?.text)) {
        shown.add(shownAs(layers, node.id, open));
        const snipSource = node.run?.output?.text && node.run.output.text.toLowerCase().includes(q)
          ? node.run.output.text
          : node.record?.output?.text && node.record.output.text.toLowerCase().includes(q)
            ? node.record.output.text
            : node.said || node.record?.detail || node.run?.command || '';
        pushMatch({ id: node.id, revealId: node.id, kind: node.level, title: node.level === 'line' ? lineName(node) : node.title, snippet: excerptAround(snipSource, q, 92), lineTitle: node.level === 'line' ? undefined : lineTitleOf(node.id) });
      }
    }
    for (const item of scene.items) {
      if (item.kind === 'file' && has(item.ref)) {
        shown.add(item.id);
        pushMatch({ id: item.ref, revealId: item.id, kind: 'file', title: item.ref, snippet: fileLabel(layers.artifacts.get(item.ref)?.category ?? kindOf(item.ref)), lineTitle: lineName(layers.nodes.get(item.line)!) });
      } else if (item.kind === 'bundle' && has(...item.paths!)) {
        shown.add(item.id);
      }
    }
    for (const t of layers.touches) if (has(t.path)) {
      shown.add(shownAs(layers, t.work, open));
      const revealId = fileRevealOf(t.path);
      if (revealId) {
        const lid = revealId.slice(0, revealId.indexOf('|'));
        shown.add(open.has(lid) ? revealId : lid);
        pushMatch({ id: t.path, revealId, kind: 'file', title: t.path, snippet: t.verb, lineTitle: lineName(layers.nodes.get(lid)!) });
      }
    }
    return { shown, raw: matches.map(m => m.revealId), matches };
  }, [query, serverHits, layers, lines, scene, open]);

  return { query, setQuery, searchFocused, setSearchFocused, searchCursor, setSearchCursor, searchWrapRef, found };
}
