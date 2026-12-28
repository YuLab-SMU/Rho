import type { HotWorkGraphPorts } from './hot-graph.js';
import type { SearchDoc } from './graph-search.js';
import { type Level, flows } from '../work-layers.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';

export function populate(this: Pick<HotWorkGraphPorts,
    'graph' | 'layers' | 'lineOfNode' | 'openNotes' | 'scriptAst'
    | 'searchDocs' | 'searchIndex'>): void {
  const docs: SearchDoc[] = [];

  for (const node of this.layers.nodes.values()) {
    const lineId = this.lineOfNode(node.id);
    this.graph.mergeNode(node.id, { kind: 'work', level: node.level, title: node.title, start: node.start, end: node.end });
    if (node.parent && this.layers.nodes.has(node.parent)) {
      const p = this.layers.nodes.get(node.parent)!;
      this.graph.mergeNode(p.id, { kind: 'work', level: p.level, title: p.title, start: p.start, end: p.end });
      this.graph.addDirectedEdge(node.parent, node.id, { rel: 'contains' });
    }
    if (node.level !== 'workspace') {
      const bodyParts = [
        node.text ?? '',
        node.answer ?? '',
        node.record?.detail ?? '',
        node.run?.command ?? '',
        node.run?.output?.text?.slice(0, 600) ?? '',
      ].filter(Boolean).join(' ');
      const doc: SearchDoc = {
        id: node.id,
        docKind: node.level as Exclude<Level, 'workspace'>,
        title: redactSecrets(node.title),
        path: '',
        claim: '',
        said: redactSecrets(node.said ?? ''),
        body: redactSecrets(bodyParts),
        lineId,
        at: Number.isFinite(node.end) ? node.end : 0,
      };
      docs.push(doc);
      this.searchDocs.set(doc.id, doc);
    }
  }

  for (const art of this.layers.artifacts.values()) {
    const fid = 'file:' + art.path;
    this.graph.mergeNode(fid, { kind: 'artifact', path: art.path, category: art.category, exists: art.exists });
    const latest = art.nodes.at(-1);
    const doc: SearchDoc = {
      id: art.path,
      docKind: 'file',
      title: art.title,
      path: art.path,
      claim: '',
      said: art.category ?? '',
      body: art.path,
      lineId: null,
      at: latest?.capturedAt ?? latest?.at ?? 0,
    };
    docs.push(doc);
    this.searchDocs.set('file:' + art.path, doc);
  }

  for (const t of this.layers.touches) {
    const fid = 'file:' + t.path;
    if (!this.graph.hasNode(fid)) {
      this.graph.addNode(fid, { kind: 'artifact', path: t.path, category: null, exists: false });
    }
    if (this.graph.hasNode(t.work)) {
      if (t.makes) {
        this.graph.addDirectedEdge(t.work, fid, { rel: 'makes', verb: t.verb, basis: t.basis, at: t.at });
      } else {
        this.graph.addDirectedEdge(fid, t.work, { rel: 'uses', verb: t.verb, basis: t.basis, at: t.at });
      }
    }
  }

  for (const fl of flows(this.layers)) {
    if (this.graph.hasNode(fl.from) && this.graph.hasNode(fl.to)) {
      this.graph.addDirectedEdge(fl.from, fl.to, { rel: 'flow', paths: fl.paths });
    }
  }

  // Static script-AST lineage edges (clearly labeled `basis: 'declared'`, never conflated with
  // runtime execution) so external/unrecorded R and Python scripts still link inputs to outputs.
  for (const [scriptPath, ast] of this.scriptAst) {
    const sid = 'file:' + scriptPath;
    if (!this.graph.hasNode(sid)) {
      this.graph.addNode(sid, { kind: 'artifact', path: scriptPath, category: 'code', exists: true });
    }
    for (const readPath of ast.staticReads) {
      const rid = 'file:' + readPath;
      if (!this.graph.hasNode(rid)) this.graph.addNode(rid, { kind: 'artifact', path: readPath, category: null, exists: false });
      this.graph.addDirectedEdge(rid, sid, { rel: 'static_reads', basis: 'declared', source: 'script-ast' });
    }
    for (const writePath of ast.staticWrites) {
      const wid = 'file:' + writePath;
      if (!this.graph.hasNode(wid)) this.graph.addNode(wid, { kind: 'artifact', path: writePath, category: null, exists: false });
      this.graph.addDirectedEdge(sid, wid, { rel: 'static_writes', basis: 'declared', source: 'script-ast' });
    }
  }

  for (const c of this.layers.claims) {
    this.graph.mergeNode(c.id, { kind: 'claim', claimKind: c.kind, line: c.line, ground: c.ground });
    if (this.graph.hasNode(c.line)) {
      this.graph.addDirectedEdge(c.line, c.id, { rel: 'declares' });
    }
    if (c.written && this.graph.hasNode(c.written)) {
      this.graph.addDirectedEdge(c.written, c.id, { rel: 'wrote_claim' });
    }
    for (const p of c.paths) {
      const fid = 'file:' + p;
      if (!this.graph.hasNode(fid)) this.graph.addNode(fid, { kind: 'artifact', path: p, category: null, exists: false });
      this.graph.addDirectedEdge(fid, c.id, { rel: 'supports', basis: 'declared' });
    }
    const doc: SearchDoc = {
      id: c.id,
      docKind: 'claim',
      title: redactSecrets(c.text),
      path: c.paths.join(' '),
      claim: redactSecrets(c.text),
      said: (c.statement.alternatives ?? []).map(a => redactSecrets(a.text)).join(' '),
      body: c.paths.join(' '),
      lineId: c.line,
      at: c.substantiveAt ?? c.trace?.written?.at ?? 0,
    };
    docs.push(doc);
    this.searchDocs.set(c.id, doc);
  }

  for (const note of this.openNotes) {
    const nid = 'note:' + note.annotationId;
    const doc: SearchDoc = {
      id: nid,
      docKind: 'note',
      title: redactSecrets(note.anchorSummary),
      path: note.path ?? '',
      claim: redactSecrets(note.preview),
      said: note.handedOff ? 'handed-off open note' : 'open note',
      body: [note.annotationId, note.anchorSummary, note.path ?? '', note.locus ?? '', redactSecrets(note.preview)].filter(Boolean).join(' '),
      lineId: null,
      at: Date.now(),
    };
    docs.push(doc);
    this.searchDocs.set(nid, doc);
  }

  this.searchIndex.addAll(docs);
}
