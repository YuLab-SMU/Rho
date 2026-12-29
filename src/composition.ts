import { metadata } from './storage/metadata.js';
import path from 'node:path';
import { canonical, digest, now, requireThat } from '@rho-workspace/plugin-contracts';
import type { Project } from './state.js';
export const compositionLimits = { maxNodes: 256, maxUndo: 32, maxReceipts: 256, maxBytes: 32 * 1024 * 1024 };
const format = 'rho.composition/1';
const identity = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9._:@-]{1,128}$/.test(s);
export class Compositions {
  limits: typeof compositionLimits;
  constructor(public project: Project, public validateViews: (views: any[], retained: any[]) => Promise<any>, limits: Partial<typeof compositionLimits> = {}) { this.limits = { ...compositionLimits, ...limits }; }
  private async file(id: string) {
    requireThat(identity(id), 'invalid', 'Invalid composition identity.');
    return path.join(await metadata(this.project).directory(this.project.root, 'compositions'), digest(id) + '.json');
  }
  validate(c: any) {
    requireThat(c.format === format && Array.isArray(c.nodes) && c.nodes.length > 0 && c.nodes.length <= this.limits.maxNodes, 'invalid', 'Choose a bounded structured composition.');
    const nodes = new Map<string, any>();
    for (const n of c.nodes) {
      requireThat(identity(n.id) && !nodes.has(n.id) && ['group', 'view'].includes(n.kind), 'invalid', 'Nodes need unique stable identities and group/view kinds.');
      requireThat(n.kind === 'group' ? Array.isArray(n.children) && new Set(n.children).size === n.children.length : typeof n.component === 'string' && typeof n.version === 'string' && n.props && n.bindings && !n.children, 'invalid', 'Invalid group or view contract.');
      if (n.kind === 'group' && n.presentation) requireThat(n.presentation.mode === 'tabs' || n.presentation.mode === 'split' && ['horizontal', 'vertical'].includes(n.presentation.axis) && n.presentation.weights?.length === n.children.length && n.presentation.weights.every((x: number) => Number.isFinite(x) && x > 0 && x <= 100), 'invalid', 'Split weights must match their group children.');
      if (n.kind === 'view' && n.presentation) requireThat(['normal', 'highlight'].includes(n.presentation.emphasis), 'invalid', 'View emphasis must use the selected presentation profile.');
      nodes.set(n.id, n);
    }
    const reached = new Set<string>();
    const walk = (id: string) => {
      const n = nodes.get(id);
      requireThat(n && !reached.has(id), 'invalid', 'Composition must be a single-parent, acyclic, fully referenced tree.');
      reached.add(id);
      if (n.kind === 'group') n.children.forEach(walk);
    };
    walk(c.rootId);
    requireThat(reached.size === nodes.size && nodes.get(c.rootId)?.kind === 'group', 'invalid', 'Every node must be reachable from the root group.');
  }
  private ancestors(c: any, id: string): string[] {
    const result: string[] = [];
    let child = id;
    for (;;) {
      const parent = c.nodes.find((n: any) => n.kind === 'group' && n.children.includes(child));
      if (!parent) return result;
      result.unshift(parent.id); child = parent.id;
    }
  }
  private protect(current: any, next: any) {
    for (const v of current.nodes.filter((n: any) => n.kind === 'view' && n.protected)) {
      const n = next.nodes.find((n: any) => n.id === v.id);
      requireThat(n && n.kind === 'view' && n.component === v.component && n.version === v.version && canonical(n.bindings) === canonical(v.bindings) && canonical(this.ancestors(current, v.id)) === canonical(this.ancestors(next, v.id)), 'condition', 'A protected view cannot be closed, moved, replaced or rebound.', { viewId: v.id });
      // Reordering any ancestor is movement too. Ignore unrelated siblings
      // inserted/removed before it, but preserve the order of retained siblings.
      for (const id of [...this.ancestors(current, v.id), v.id]) {
        const oldNode = current.nodes.find((n: any) => n.id === id), newNode = next.nodes.find((n: any) => n.id === id);
        requireThat(canonical(oldNode?.presentation ?? null) === canonical(newNode?.presentation ?? null), 'condition', 'Protected view presentation and ancestor geometry cannot change.', { viewId: v.id });
        const before = current.nodes.find((n: any) => n.children?.includes(id));
        const after = next.nodes.find((n: any) => n.children?.includes(id));
        if (before && after) {
          const retained = before.children.filter((x: string) => after.children.includes(x));
          requireThat(canonical(retained) === canonical(after.children.filter((x: string) => retained.includes(x))), 'condition', 'A protected view ancestor cannot be reordered.', { viewId: v.id });
        }
      }
    }
  }
  async read(id: string) { return metadata(this.project).readJson<any>(await this.file(id)); }
  async transact(body: any, author: string, kind: 'apply' | 'undo' | 'protect' | 'delete' = 'apply') {
    requireThat(identity(body.changeId) && Number.isSafeInteger(body.expectedVersion) && body.expectedVersion >= 0, 'invalid', 'Conditional version and stable changeId are required.');
    const file = await this.file(body.compositionId);
    const current = await metadata(this.project).readJson<any>(file, null);
    const requestDigest = digest(canonical({ kind, body, author }));
    const old = current?.receipts?.find((r: any) => r.changeId === body.changeId);
    if (old) {
      requireThat(old.requestDigest === requestDigest, 'conflict', 'changeId already names different content or author.');
      return { ...current, receipt: old };
    }
    requireThat((current?.version ?? 0) === body.expectedVersion, 'stale', 'Composition version changed. Missing receipts do not authorize replay.', { actualVersion: current?.version ?? 0, retainedFromVersion: current?.retainedFromVersion });
    const previous = current?.format === format ? current : { format, rootId: '', nodes: [] };
    let next = structuredClone(previous);
    const snapshot = (c: any) => ({
      rootId: c.rootId,
      nodes: c.nodes,
      ...(c.deleted ? { deleted: true } : {}),
      ...(typeof c.title === 'string' ? { title: c.title } : {}),
      ...(typeof c.purpose === 'string' ? { purpose: c.purpose } : {}),
      ...(typeof c.linkedSessionId === 'string' ? { linkedSessionId: c.linkedSessionId } : {}),
      ...(typeof c.linkedTaskId === 'string' ? { linkedTaskId: c.linkedTaskId } : {}),
    });
    const applyMetaPatch = (target: any, patch: any) => {
      if (!patch || typeof patch !== 'object') return;
      if (patch.title !== undefined) {
        if (patch.title === null || String(patch.title).trim() === '') delete target.title;
        else {
          const clean = String(patch.title).trim();
          requireThat(clean.length <= 120, 'invalid', 'Workspace title must be at most 120 characters.');
          target.title = clean;
        }
      }
      if (patch.purpose !== undefined) {
        if (patch.purpose === null || String(patch.purpose).trim() === '') delete target.purpose;
        else {
          const clean = String(patch.purpose).trim();
          requireThat(clean.length <= 240, 'invalid', 'Workspace purpose must be at most 240 characters.');
          target.purpose = clean;
        }
      }
      if (patch.linkedSessionId !== undefined) {
        if (patch.linkedSessionId === null || String(patch.linkedSessionId).trim() === '') delete target.linkedSessionId;
        else {
          const clean = String(patch.linkedSessionId).trim();
          requireThat(identity(clean), 'invalid', 'Invalid linkedSessionId.');
          target.linkedSessionId = clean;
        }
      }
      if (patch.linkedTaskId !== undefined) {
        if (patch.linkedTaskId === null || String(patch.linkedTaskId).trim() === '') delete target.linkedTaskId;
        else {
          const clean = String(patch.linkedTaskId).trim();
          requireThat(identity(clean), 'invalid', 'Invalid linkedTaskId.');
          target.linkedTaskId = clean;
        }
      }
    };
    let history = current?.history ?? [];
    if (kind === 'undo') {
      requireThat(history.length, 'condition', 'No retained layout transaction can be undone.');
      delete next.title; delete next.purpose; delete next.linkedSessionId; delete next.linkedTaskId;
      next = { ...next, deleted: false, ...structuredClone(history.at(-1).snapshot) }; history = history.slice(0, -1);
      for (const n of next.nodes) {
        const existing = previous.nodes.find((v: any) => v.id === n.id);
        if (n.kind === 'view') n.protected = existing?.protected ?? false;
      }
    } else if (kind === 'delete') {
      requireThat(current?.format === format && !current.deleted, 'condition', 'Choose an existing Studio workspace.');
      requireThat(!body.compositionId.startsWith('conversation-'), 'condition', 'A conversation\'s Studio belongs to its conversation.');
      // Its views go with it, as closing them would; undo brings the workspace back as it was.
      requireThat(!current.nodes.some((n: any) => n.kind === 'view' && n.protected), 'condition', 'This Studio workspace holds a protected view. Remove its protection first; project files and sessions are separate.');
      next.deleted = true;
      history = [...history, { version: current.version, snapshot: snapshot(previous) }].slice(-this.limits.maxUndo);
    } else if (kind === 'protect') {
      requireThat(!current?.deleted, 'condition', 'This Studio workspace was deleted.');
      requireThat(typeof body.protected === 'boolean', 'invalid', 'Protection must be explicit.');
      const view = next.nodes.find((n: any) => n.id === body.viewId && n.kind === 'view');
      requireThat(view, 'not_found', 'View is not present.'); view.protected = body.protected;
    } else {
      requireThat(!current?.deleted || body.operations?.length === 1 && body.operations[0].op === 'replace', 'condition', 'Recreate a deleted Studio workspace with one conditional replacement, or undo its deletion.');
      next.deleted = false;
      requireThat(Array.isArray(body.operations) && body.operations.length > 0 && body.operations.length <= this.limits.maxNodes, 'invalid', 'Supply a bounded atomic operation batch.');
      for (const op of body.operations) {
        if (op.op === 'meta') {
          requireThat(next.nodes.length > 0 && !!next.rootId, 'condition', 'Create the workspace layout before updating its metadata.');
          applyMetaPatch(next, op);
          continue;
        }
        const node = next.nodes.find((n: any) => n.id === op.id);
        const containsProtected = node && [node.id, ...next.nodes.filter((n: any) => this.ancestors(next, n.id).includes(node.id)).map((n: any) => n.id)].some(id => next.nodes.find((n: any) => n.id === id)?.protected);
        if (['move', 'remove', 'bind'].includes(op.op)) requireThat(!containsProtected, 'condition', 'A protected view or its ancestor cannot be moved, closed or rebound.');
        if (op.op === 'replace') {
          requireThat(body.operations.length === 1, 'invalid', 'Full replacement must be the only operation.');
          next.rootId = op.rootId; next.nodes = structuredClone(op.nodes);
          requireThat(Array.isArray(next.nodes) && next.nodes.every((n: any) => !n.protected || previous.nodes.some((p: any) => p.id === n.id && p.protected)), 'condition', 'Set protection through view.protection.set.');
          this.validate(next);
          for (const n of next.nodes) if (n.kind === 'view') n.protected = previous.nodes.find((p: any) => p.id === n.id)?.protected ?? false;
        } else if (op.op === 'insert' || op.op === 'move') {
          const parent = next.nodes.find((n: any) => n.id === op.parentId);
          requireThat(parent?.kind === 'group' && Number.isSafeInteger(op.index) && op.index >= 0 && op.index <= parent.children.length, 'invalid', 'Choose a group parent and valid insertion index.');
          if (op.op === 'insert') {
            requireThat(op.node && !next.nodes.some((n: any) => n.id === op.node.id) && !op.node.protected && (op.node.kind !== 'group' || op.node.children?.length === 0), 'invalid', 'Insert one new unprotected leaf or empty group.');
            next.nodes.push(structuredClone(op.node)); parent.children.splice(op.index, 0, op.node.id);
          } else {
            requireThat(node && node.id !== next.rootId && node.id !== parent.id && !this.ancestors(next, parent.id).includes(node.id), 'invalid', 'Movement would create a cycle or move the root.');
            for (const n of next.nodes) if (n.kind === 'group') n.children = n.children.filter((id: string) => id !== node.id);
            parent.children.splice(op.index, 0, node.id);
          }
        } else if (op.op === 'remove') {
          requireThat(node && node.id !== next.rootId, 'invalid', 'Cannot remove an absent node or root.');
          const ids = next.nodes.filter((n: any) => n.id === node.id || this.ancestors(next, n.id).includes(node.id)).map((n: any) => n.id);
          next.nodes = next.nodes.filter((n: any) => !ids.includes(n.id));
          for (const n of next.nodes) if (n.kind === 'group') n.children = n.children.filter((id: string) => !ids.includes(id));
        } else if (op.op === 'props' || op.op === 'bind') {
          requireThat(node?.kind === 'view', 'invalid', 'Select an existing view.');
          if (op.op === 'props') node.props = structuredClone(op.props); else node.bindings = structuredClone(op.bindings);
        } else requireThat(false, 'invalid', 'Unknown composition operation.');
        this.validate(next);
      }
      if (body.meta) applyMetaPatch(next, body.meta);
      if (previous.nodes.length) history = [...history, { version: current.version, snapshot: snapshot(previous) }].slice(-this.limits.maxUndo);
    }
    this.validate(next);
    if (kind !== 'protect' && previous.nodes.length) this.protect(previous, next);
    const views = next.nodes.filter((n: any) => n.kind === 'view').map(({ kind, protected: protection, ...v }: any) => v);
    const availability = await this.validateViews(views, [...(previous.views ?? []), ...(kind === 'undo' ? current.history.flatMap((h: any) => h.snapshot.nodes.filter((n: any) => n.kind === 'view')) : [])]);
    const receipt = { changeId: body.changeId, author, version: (current?.version ?? 0) + 1, requestDigest, at: now(), kind };
    const receipts = [...(current?.receipts ?? []), receipt].slice(-this.limits.maxReceipts);
    const createdBy: string = typeof current?.createdBy === 'string' && current.createdBy
      ? current.createdBy
      : (typeof current?.receipts?.[0]?.author === 'string' ? current.receipts[0].author : (typeof current?.author === 'string' ? current.author : author));
    const createdAt: string = typeof current?.createdAt === 'string' && current.createdAt
      ? current.createdAt
      : (typeof current?.receipts?.[0]?.at === 'string' ? current.receipts[0].at : (typeof current?.acknowledgedAt === 'string' ? current.acknowledgedAt : receipt.at));
    const collabMap = new Map<string, { principal: string; role: 'creator' | 'collaborator'; firstAt: string; lastAt: string }>();
    const noteCollaborator = (principal: string, at: string) => {
      if (!principal) return;
      const role = principal === createdBy ? 'creator' : 'collaborator';
      const prev = collabMap.get(principal);
      if (!prev) collabMap.set(principal, { principal, role, firstAt: at, lastAt: at });
      else {
        if (at < prev.firstAt) prev.firstAt = at;
        if (at > prev.lastAt) prev.lastAt = at;
      }
    };
    noteCollaborator(createdBy, createdAt);
    for (const c of Array.isArray(current?.collaborators) ? current.collaborators : []) {
      if (c && typeof c.principal === 'string' && typeof c.firstAt === 'string' && typeof c.lastAt === 'string') {
        noteCollaborator(c.principal, c.firstAt);
        noteCollaborator(c.principal, c.lastAt);
      }
    }
    for (const r of receipts) {
      if (typeof r.author === 'string' && typeof r.at === 'string') noteCollaborator(r.author, r.at);
    }
    const collaborators = [...collabMap.values()].slice(0, 32);
    const result = {
      format,
      compositionId: body.compositionId,
      rootId: next.rootId,
      nodes: next.nodes,
      views,
      availability,
      ...(next.deleted ? { deleted: true } : {}),
      ...(typeof next.title === 'string' ? { title: next.title } : {}),
      ...(typeof next.purpose === 'string' ? { purpose: next.purpose } : {}),
      ...(typeof next.linkedSessionId === 'string' ? { linkedSessionId: next.linkedSessionId } : {}),
      ...(typeof next.linkedTaskId === 'string' ? { linkedTaskId: next.linkedTaskId } : {}),
      createdBy,
      createdAt,
      collaborators,
      version: receipt.version,
      author,
      acknowledgedAt: receipt.at,
      history,
      receipts,
      retainedFromVersion: receipts[0].version,
      undoRetainedFromVersion: history[0]?.version ?? receipt.version,
      receipt,
    };
    requireThat(Buffer.byteLength(JSON.stringify(result) + '\n') <= this.limits.maxBytes, 'limit', 'Composition byte budget reached; existing state is preserved.', { limit: 'maxBytes', maximum: this.limits.maxBytes });
    await metadata(this.project).atomicJson(file, result); return result;
  }
}
