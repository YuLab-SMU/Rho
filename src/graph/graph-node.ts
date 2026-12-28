import type { HotWorkGraphPorts } from './hot-graph.js';
import type { ColdAnnotationThread } from '@rho-workspace/plugin-annotations';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { type WorkNode, ancestors, type Verb } from '../work-layers.js';
import { clipText, isoOrNull, resourceUri } from './graph-format.js';
import type { Basis } from '../work-graph.js';

export function readNode(this: Pick<HotWorkGraphPorts,
    'claimSummary' | 'decodeCursor' | 'encodeCursor' | 'latestArtifactNode' | 'layers'
    | 'lineOfNode' | 'openNotes' | 'revision'>,
  requestedId: string,
  limit: number,
  cursor: string | undefined,
  cutoff: number,
  coldNoteThread?: ColdAnnotationThread | null,
): Record<string, unknown> {
  // Support cold zero-wakeup inspection of sticky notes via `note:<annotationId>` (or direct annotationId).
  const noteId = requestedId.startsWith('note:') ? requestedId.slice(5) : requestedId;
  const matchedOpenNote = this.openNotes.find(n => n.annotationId === noteId);
  if (coldNoteThread || (requestedId.startsWith('note:') && matchedOpenNote)) {
    const note = coldNoteThread ?? {
      ...matchedOpenNote!,
      status: 'open',
      kind: 'note',
      messages: [{ id: matchedOpenNote!.replyTo ?? '', author: 'person', at: '', text: matchedOpenNote!.preview }],
    };
    const tag = note.handedOff ? (note.unread ? '[HANDED-OFF,UNREAD]' : '[HANDED-OFF]') : note.unread ? '[UNREAD]' : `[${note.status}]`;
    const resStr = note.resource ? `${note.resource.id}@${note.resource.version}` : 'none';
    const topo = [
      `[WorkGraph Note] note:${note.annotationId} ${tag} (${note.anchorSummary})`,
      `  path: ${note.path ?? '(none)'} | resource: ${resStr} | version: ${note.version ?? 1} | replyTo: ${note.replyTo ?? '(none)'}`,
      ...note.messages.map(m => `  [${m.author}] (${m.id.slice(0, 12)}): ${redactSecrets(m.text)}`),
      ...(note.rows?.length ? [`  anchoredRows (${note.rows.length}): ${JSON.stringify(note.rows.slice(0, 4)).slice(0, 1200)}`] : []),
    ];
    return {
      mode: 'node',
      revision: this.revision,
      found: true,
      nodeId: 'note:' + note.annotationId,
      node: {
        id: 'note:' + note.annotationId,
        level: 'note',
        title: redactSecrets(note.anchorSummary),
        annotationId: note.annotationId,
        status: note.status,
        handedOff: note.handedOff,
        unread: note.unread,
        ...(note.path ? { path: note.path } : {}),
        ...(note.locus ? { locus: note.locus } : {}),
        ...(note.resource ? { resource: note.resource } : {}),
        ...(typeof note.version === 'number' ? { expectedVersion: note.version } : {}),
        ...(note.replyTo ? { replyTo: note.replyTo } : {}),
      },
      note: {
        ...note,
        messages: note.messages.map(m => ({ ...m, text: redactSecrets(m.text) })),
      },
      breadcrumbs: [{ id: this.layers.root, level: 'workspace', title: 'Workspace' }],
      children: [],
      totalChildren: 0,
      touches: [],
      claims: [],
      truncated: false,
      nextCursor: null,
      topology: topo.join('\n'),
    };
  }

  // Allow addressing a talk by `t:<convId>` even on single-conversation lines!
  let node = this.layers.nodes.get(requestedId);
  if (!node && requestedId.startsWith('t:')) {
    const convId = requestedId.slice(2);
    const matchingAsks = [...this.layers.nodes.values()].filter(n => n.level === 'ask' && n.conversationId === convId);
    if (matchingAsks.length) {
      const parentLine = matchingAsks[0]!.parent ? this.layers.nodes.get(matchingAsks[0]!.parent) : undefined;
      node = {
        id: requestedId,
        level: 'talk',
        parent: parentLine?.id ?? this.layers.root,
        children: matchingAsks.map(a => a.id),
        title: matchingAsks[0]!.said || matchingAsks[0]!.title,
        start: Math.min(...matchingAsks.map(a => a.start)),
        end: Math.max(...matchingAsks.map(a => a.end)),
        running: matchingAsks.some(a => a.running),
        steps: matchingAsks.reduce((s, a) => s + a.steps, 0),
        failed: matchingAsks.reduce((s, a) => s + a.failed, 0),
        conversationId: convId,
        agent: matchingAsks[0]!.agent,
      };
    }
  }
  if (!node) {
    return {
      mode: 'node',
      revision: this.revision,
      found: false,
      nodeId: requestedId,
      node: null,
      breadcrumbs: [],
      children: [],
      totalChildren: 0,
      touches: [],
      claims: [],
      truncated: false,
      nextCursor: null,
      topology: `[WorkGraph Node] ${requestedId} not found in revision ${this.revision}. Call mode="overview" or mode="search" first.`,
    };
  }

  const validChildren = node.children
    .map(cid => this.layers.nodes.get(cid))
    .filter((c): c is WorkNode => !!c && (cutoff === Infinity || c.start <= cutoff));
  const offset = this.decodeCursor(cursor, `node:${node.id}`);
  const pageChildren = validChildren.slice(offset, offset + limit).map(ch => ({
    id: ch.id,
    level: ch.level,
    title: redactSecrets(ch.title),
    ...(ch.said ? { said: clipText(ch.said, 180) } : {}),
    ...(ch.kind ? { activityKind: ch.kind } : {}),
    ...(ch.action ? { action: ch.action } : {}),
    ...(ch.outcome ? { outcome: ch.outcome } : {}),
    ...(ch.subagent ? { subagent: true } : {}),
    ...(ch.parentConversationId ? { parentConversationId: ch.parentConversationId } : {}),
    ...(ch.agentRole ? { agentRole: ch.agentRole } : {}),
    steps: ch.steps,
    failed: ch.failed,
    running: ch.running,
    startAt: isoOrNull(ch.start),
    endAt: isoOrNull(ch.end),
    childCount: ch.children.length,
  }));

  const breadcrumbs = ancestors(this.layers, node.id)
    .reverse()
    .map(id => {
      const anc = this.layers.nodes.get(id);
      return anc ? { id: anc.id, level: anc.level, title: redactSecrets(anc.title) } : { id, level: 'talk', title: id };
    });

  // Collect direct or rolled-up file touches for this node
  const subtreeTouches = this.layers.touches.filter(t => {
    if (cutoff !== Infinity && t.at > cutoff) return false;
    if (t.work === node!.id) return true;
    return ancestors(this.layers, t.work).includes(node!.id) || (node!.level === 'talk' && node!.children.some(aid => ancestors(this.layers, t.work).includes(aid)));
  });
  const touchSummaryMap = new Map<string, { path: string; verbs: Set<Verb>; bases: Set<Basis>; makes: boolean; count: number; latestAt: number; resourceUri: string | null }>();
  for (const t of subtreeTouches) {
    const cur = touchSummaryMap.get(t.path) ?? {
      path: t.path,
      verbs: new Set<Verb>(),
      bases: new Set<Basis>(),
      makes: false,
      count: 0,
      latestAt: t.at,
      resourceUri: resourceUri(this.latestArtifactNode(t.path, cutoff)?.resource),
    };
    cur.verbs.add(t.verb);
    cur.bases.add(t.basis);
    if (t.makes) cur.makes = true;
    cur.count++;
    cur.latestAt = Math.max(cur.latestAt, t.at);
    touchSummaryMap.set(t.path, cur);
  }
  const touchList = [...touchSummaryMap.values()]
    .sort((a, b) => Number(b.makes) - Number(a.makes) || b.latestAt - a.latestAt)
    .slice(0, 64)
    .map(t => ({
      path: t.path,
      makes: t.makes,
      verbs: [...t.verbs],
      bases: [...t.bases],
      count: t.count,
      latestAt: isoOrNull(t.latestAt),
      resourceUri: t.resourceUri,
    }));

  const lineId = node.level === 'line' ? node.id : this.lineOfNode(node.id);
  const nodeClaims = node.level === 'line'
    ? this.layers.claims.filter(c => c.line === node!.id).map(c => this.claimSummary(c))
    : [];

  const stepDetail = node.level === 'step'
    ? (() => {
        const rawCmd = node.run?.command ?? node.record?.detail ?? null;
        const rawOut = node.run?.output ?? node.record?.output ?? null;
        const outText = rawOut?.text ? redactSecrets(rawOut.text) : null;
        return {
          action: node.action ?? null,
          outcome: node.outcome ?? null,
          command: rawCmd ? clipText(rawCmd, 4096) : null,
          durationMs: node.run?.durationMs ?? null,
          exit: node.run?.end ?? null,
          outputExcerpt: outText ? (outText.length > 2048 ? outText.slice(0, 2047) + '…' : outText) : null,
          ...(rawOut && typeof rawOut.cut === 'boolean' ? { outputCut: rawOut.cut, outputLines: rawOut.lines } : {}),
        };
      })()
    : undefined;

  // Support text-offset paging for long ask answers (`cursor="text:<offset>"`) without scraping `.rho/`.
  const ANSWER_PAGE_CHARS = 2400;
  const textOffsetMatch = /^text:(\d+)$/.exec(cursor ?? '');
  const answerOffset = textOffsetMatch ? Math.max(0, Number.parseInt(textOffsetMatch[1]!, 10)) : 0;
  const fullAnswer = node.answer ? redactSecrets(node.answer) : null;
  const answerSlice = fullAnswer ? fullAnswer.slice(answerOffset, answerOffset + ANSWER_PAGE_CHARS) : null;
  const answerNextCursor = fullAnswer && answerOffset + ANSWER_PAGE_CHARS < fullAnswer.length
    ? `text:${answerOffset + ANSWER_PAGE_CHARS}`
    : null;

  const childNextCursor = this.encodeCursor(offset + limit, validChildren.length, `node:${node.id}`);
  const nextCursor = textOffsetMatch ? answerNextCursor : (childNextCursor ?? answerNextCursor);
  const topo: string[] = [
    `[WorkGraph Node] ${node.id} (${node.level}) "${redactSecrets(node.title)}" steps=${node.steps} failed=${node.failed} children=${validChildren.length} [${offset}..${offset + pageChildren.length}]`,
    `  path: ${breadcrumbs.map(b => `${b.id}`).join(' > ')}`,
  ];
  for (const ch of pageChildren) {
    const subTag = ch.subagent ? ` [subagent${ch.agentRole ? ':' + ch.agentRole : ''}]` : '';
    topo.push(`  ├─ ${ch.id} (${ch.level})${subTag} "${ch.title}"${ch.outcome ? ` [${ch.outcome}]` : ''} (${ch.steps}s)`);
  }
  if (childNextCursor) topo.push(`  └─ ... ${validChildren.length - (offset + pageChildren.length)} more children (nextCursor="${childNextCursor}")`);
  if (stepDetail?.outputExcerpt) {
    topo.push(`  output: ${stepDetail.outputExcerpt.slice(0, 600)}${stepDetail.outputExcerpt.length > 600 ? '…' : ''}`);
  }
  if (touchList.length) {
    topo.push(`  files: ${touchList.slice(0, 8).map(t => `${t.path}[${t.verbs.join('/')}:${t.bases.join('/')}]`).join(', ')}`);
  }

  return {
    mode: 'node',
    revision: this.revision,
    found: true,
    nodeId: node.id,
    node: {
      id: node.id,
      level: node.level,
      title: redactSecrets(node.title),
      ...(node.said ? { said: redactSecrets(node.said) } : {}),
      ...(node.conversationId ? { conversationId: node.conversationId } : {}),
      ...(node.agent ? { agent: node.agent } : {}),
      ...(node.subagent ? { subagent: true } : {}),
      ...(node.parentConversationId ? { parentConversationId: node.parentConversationId } : {}),
      ...(node.agentRole ? { agentRole: node.agentRole } : {}),
      ...(node.text ? { prompt: clipText(node.text, 2400) } : {}),
      ...(answerSlice !== null ? { answer: answerSlice, ...(fullAnswer && fullAnswer.length > ANSWER_PAGE_CHARS ? { answerOffset, answerLength: fullAnswer.length } : {}) } : {}),
      steps: node.steps,
      failed: node.failed,
      running: node.running,
      startAt: isoOrNull(node.start),
      endAt: isoOrNull(node.end),
      ...(lineId ? { lineId } : {}),
      ...(stepDetail ? { stepDetail } : {}),
    },
    breadcrumbs,
    children: pageChildren,
    totalChildren: validChildren.length,
    touches: touchList,
    claims: nodeClaims,
    truncated: nextCursor !== null,
    nextCursor,
    topology: topo.join('\n'),
  };
}
