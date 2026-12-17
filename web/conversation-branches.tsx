import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { BrowserClient } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';

type BranchRead = RhoOutput<'conversation.branch.read'>;
type BranchSummary = BranchRead['conversation'];
type Handoff = BranchRead['incoming'][number];
const saved = (key: string) => { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; } };
const put = (key: string, value: unknown | null) => { try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, JSON.stringify(value)); } catch {} };
const uid = (prefix: string) => prefix + '-' + crypto.randomUUID();

export function ConversationBranches({ client, projectId, conversation, onOpen, disabled = false }: {
  client: BrowserClient; projectId: string; conversation: BranchSummary;
  onOpen: (conversationId: string) => void; disabled?: boolean;
}) {
  const storage = 'rho.conversation.branch.v1:' + projectId + ':' + conversation.conversationId;
  const [data, setData] = useState<BranchRead | null>(null), [anchor, setAnchor] = useState(''), [goal, setGoal] = useState('');
  const [summary, setSummary] = useState(''), [paths, setPaths] = useState(''), [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(''), [problem, setProblem] = useState(''), [notice, setNotice] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const currentAnchor = anchor || data?.anchors.at(-1)?.turnId || '';
  const maxDepth = Number((data?.limits as { maxDepth?: number } | undefined)?.maxDepth ?? 32);
  const canCreateChild = (data?.branch?.depth ?? 0) < maxDepth;
  useEffect(() => {
    let active = true;
    client.call('conversation.branch.read', { projectId, conversationId: conversation.conversationId, ...(currentAnchor ? { turnId: currentAnchor } : {}) }).then(value => {
      if (!active) return;
      setData(value); setProblem('');
      setAnchor(old => old || value.anchors.at(-1)?.turnId || '');
    }, error => { if (active) setProblem(error instanceof Error ? error.message : 'Branch history could not be read.'); });
    return () => { active = false; };
  }, [client, projectId, conversation.conversationId, conversation.version, currentAnchor, refreshKey]);
  const refresh = () => setRefreshKey(n => n + 1);
  const review = async (handoff: Handoff, decision: 'accepted' | 'needs-changes') => {
    const note = reviewNotes[handoff.id] ?? '';
    if (decision === 'needs-changes' && !note.trim()) { setProblem('Add a review note before requesting changes.'); return; }
    const key = storage + ':review:' + handoff.id;
    const prior = saved(key);
    const req = prior && prior.expectedVersion === data?.conversation.version && prior.decision === decision && prior.note === note
      ? prior : { changeId: uid('review'), expectedVersion: data?.conversation.version ?? conversation.version, decision, note };
    put(key, req); setBusy('review:' + handoff.id); setProblem(''); setNotice('');
    try {
      await client.call('conversation.handoff.review', { projectId, conversationId: conversation.conversationId, handoffId: handoff.id, ...req });
      put(key, null); setNotice(decision === 'accepted' ? 'Result accepted. It will be included in the next parent message while its source and files stay current.' : 'Changes requested from the child conversation.'); refresh();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'The review was not confirmed. Retry the same review.'); }
    finally { setBusy(''); }
  };
  const sync = async () => {
    if (!data?.parent) return;
    const key = storage + ':sync';
    setBusy('sync'); setProblem(''); setNotice('');
    try {
      const parent = await client.call('conversation.branch.read', { projectId, conversationId: data.parent.conversationId });
      const turnId = parent.anchors.at(-1)?.turnId;
      if (!turnId) { setProblem('The parent has no settled message to synchronize.'); return; }
      const child = await client.call('conversation.branch.read', { projectId, conversationId: conversation.conversationId });
      const prior = saved(key);
      const req = prior && prior.turnId === turnId && prior.expectedVersion === child.conversation.version && prior.parentVersion === parent.conversation.version
        ? prior : { changeId: uid('sync'), expectedVersion: child.conversation.version, parentVersion: parent.conversation.version, turnId };
      put(key, req);
      await client.call('conversation.branch.sync', { projectId, conversationId: conversation.conversationId, ...req });
      put(key, null); setNotice('A new parent snapshot is ready for this branch’s next message. Earlier turns keep their original context.'); refresh();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Context sync was not confirmed. Retry the same sync.'); }
    finally { setBusy(''); }
  };
  const submit = async () => {
    if (!data || !currentAnchor || !summary.trim()) { setProblem('Choose a settled source message and write a result summary.'); return; }
    const key = storage + ':submit';
    const request = { turnId: currentAnchor, summary, paths: paths.split(/\r?\n/).map(p => p.trim()).filter(Boolean) };
    const prior = saved(key);
    const req = prior && prior.expectedVersion === data.conversation.version && prior.turnId === request.turnId && prior.summary === request.summary && JSON.stringify(prior.paths) === JSON.stringify(request.paths)
      ? prior : { changeId: uid('handoff'), expectedVersion: data.conversation.version, ...request };
    put(key, req); setBusy('submit'); setProblem(''); setNotice('');
    try {
      await client.call('conversation.handoff.submit', { projectId, conversationId: conversation.conversationId, ...req });
      put(key, null); setSummary(''); setPaths(''); setNotice('The result is in the parent inbox. It has not started a parent Agent turn.'); refresh();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'The result was not confirmed. Retry the same handoff.'); }
    finally { setBusy(''); }
  };
  const start = async () => {
    if (!data || !currentAnchor || !goal.trim()) { setProblem('Choose a settled source message and describe the branch goal.'); return; }
    const key = storage + ':start';
    const prior = saved(key);
    const req = prior && prior.expectedVersion === data.conversation.version && prior.turnId === currentAnchor && prior.text === goal
      ? prior : { changeId: uid('branch'), expectedVersion: data.conversation.version, turnId: currentAnchor, text: goal };
    put(key, req); setBusy('start'); setProblem(''); setNotice('');
    try {
      const reply = await client.call('conversation.start', { projectId, changeId: req.changeId, text: req.text, branch: { conversationId: conversation.conversationId, turnId: req.turnId, expectedVersion: req.expectedVersion } });
      put(key, null); setGoal(''); onOpen(reply.conversation.conversationId);
    } catch (error) { setProblem(error instanceof Error ? error.message : 'The child conversation was not confirmed. Retry the same branch request.'); }
    finally { setBusy(''); }
  };
  const byId = new Map((data?.tree ?? []).map(item => [item.conversationId, item]));
  const treeChildren = new Map<string, BranchSummary[]>(), treeRoots: BranchSummary[] = [];
  for (const item of data?.tree ?? []) {
    const parentId = item.branch?.parentId;
    if (parentId && byId.has(parentId)) treeChildren.set(parentId, [...(treeChildren.get(parentId) ?? []), item]);
    else treeRoots.push(item);
  }
  const renderBranch = (item: BranchSummary, seen = new Set<string>()): ReactNode => {
    if (seen.has(item.conversationId)) return null;
    const nextSeen = new Set(seen); nextSeen.add(item.conversationId);
    const current = item.conversationId === conversation.conversationId;
    const children = (treeChildren.get(item.conversationId) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const depth = item.branch?.depth ?? 0;
    return <div className="branch-tree-node" key={item.conversationId} style={{ '--branch-indent': depth < 6 ? '9px' : depth < 12 ? '4px' : '0px' } as CSSProperties}>
      <button type="button" className={'branch-tree-row' + (current ? ' is-current' : '')} aria-current={current ? 'page' : undefined} onClick={() => onOpen(item.conversationId)}>
        <span>{current ? 'Current' : depth ? 'Depth ' + depth : 'Root conversation'}</span><small><span>{item.state}</span> · {item.turns} <span>messages</span></small><strong translate="no">{item.branch?.goal ?? item.title}</strong>
      </button>
      {!!children.length && <div className="branch-tree-children">{children.map(child => renderBranch(child, nextSeen))}</div>}
    </div>;
  };
  const parentName = data?.parent?.title;
  return <details className="conversation-branches">
    <summary><strong>Research work tree</strong><span>{data?.tree.length ?? 0} conversations</span>{data?.incoming.some(h => h.status === 'pending') && <b>Parent inbox</b>}</summary>
    <div className="branch-refresh"><button type="button" className="small-button" disabled={!!busy} onClick={refresh}>Refresh research work tree and file versions</button></div>
    {problem && <p className="branch-message branch-error" role="alert">{problem}</p>}
    {notice && <p className="branch-message" role="status">{notice}</p>}
    {data?.parent && <div className="branch-parent"><span>Parent conversation</span><button type="button" onClick={() => onOpen(data.parent!.conversationId)}>{parentName} · {data.branch?.snapshots.at(-1)?.parentTurnId}</button></div>}
    {data?.parentMissing && <p className="branch-message branch-stale">Parent conversation is no longer listed. This branch keeps its inherited snapshot.</p>}
    {data?.parentUpdated && data.parent && <div className="branch-sync"><p>Parent updated · your current snapshot stays fixed until you sync it.</p><button type="button" className="small-button" disabled={disabled || !!busy || !data.anchors.length} onClick={() => void sync()}>{busy === 'sync' ? 'Syncing…' : 'Sync latest parent context'}</button></div>}
    {data?.branch?.snapshots.at(-1) && <details className="branch-context"><summary>Inherited context · {data.branch.snapshots.at(-1)!.hash.slice(0, 12)}</summary><p>Snapshot from {data.branch.snapshots.at(-1)!.parentTitle} at message {data.branch.snapshots.at(-1)!.parentTurnId}. This conversation and its Agent session are independent; project files and live notebooks remain shared.</p><pre translate="no">{data.branch.snapshots.at(-1)!.context}</pre></details>}
    {!!data?.tree.length && <div className="branch-tree"><h4>Research work tree</h4><p className="branch-message">Each branch is an independent conversation. Open any node to continue it with child branches.</p>{treeRoots.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(item => renderBranch(item))}</div>}
    {data?.anchors.length && canCreateChild ? <div className="branch-form"><h4>Create a child conversation · depth {(data?.branch?.depth ?? 0) + 1} of {maxDepth}</h4><label>Source message<select value={currentAnchor} onChange={e => setAnchor(e.target.value)}>{data.anchors.map(item => <option key={item.turnId} value={item.turnId}>{item.turnId} · {item.text}</option>)}</select></label>
      {data.preview && <details className="branch-preview"><summary>Inherited context preview · {data.preview.hash.slice(0, 12)}</summary><pre>{data.preview.context}</pre></details>}
      <label>Branch goal<textarea rows={2} maxLength={16384} value={goal} onChange={e => setGoal(e.target.value)} placeholder="For example: independently reproduce the primary model and check its assumptions" /></label>
      <p>Starts a separate conversation with a frozen context snapshot. The child can create its own children. Rho creates an output folder; project files and live notebooks remain shared.</p>
      <button type="button" className="small-button" disabled={disabled || !!busy || !goal.trim()} onClick={() => void start()}>{busy === 'start' ? 'Creating…' : 'Create child conversation'}</button>
    </div> : !canCreateChild ? <p className="branch-message">This branch has reached the maximum depth of {maxDepth}.</p> : <p className="branch-message">A completed conversation message will appear here as a branch point.</p>}
    {data?.branch && data.parent && <div className="branch-form branch-handoff"><h4>Return a result to the parent</h4><label>Source message<select value={currentAnchor} onChange={e => setAnchor(e.target.value)}>{data.anchors.map(item => <option key={item.turnId} value={item.turnId}>{item.turnId} · {item.text}</option>)}</select></label><label>Result summary<textarea rows={3} maxLength={8000} value={summary} onChange={e => setSummary(e.target.value)} placeholder="Summarize the finding, files created, checks performed, and remaining uncertainty." /></label><label>Result file paths<textarea rows={2} value={paths} onChange={e => setPaths(e.target.value)} placeholder={'research/branches/' + conversation.conversationId + '/results.csv'} /></label><p>Optional project-relative paths are recorded with SHA-256 hashes. The parent reviews each result before the next parent message can use it.</p><button type="button" className="small-button" disabled={disabled || !!busy || !summary.trim()} onClick={() => void submit()}>{busy === 'submit' ? 'Submitting…' : 'Submit result to parent'}</button></div>}
    {!!data?.outgoing.length && <div className="branch-handoffs"><h4>Returned results</h4>{data.outgoing.map(h => <HandoffCard key={h.id} handoff={h} parent={true} note={reviewNotes[h.id] ?? ''} setNote={value => setReviewNotes(old => ({ ...old, [h.id]: value }))} busy={busy === 'review:' + h.id} disabled={disabled} onReview={decision => void review(h, decision)} onOpen={() => onOpen(h.parentId)} />)}</div>}
    {!!data?.incoming.length && <div className="branch-handoffs"><h4>Parent inbox</h4>{data.incoming.map(h => <HandoffCard key={h.id} handoff={h} parent={false} note={reviewNotes[h.id] ?? ''} setNote={value => setReviewNotes(old => ({ ...old, [h.id]: value }))} busy={busy === 'review:' + h.id} disabled={disabled} onReview={decision => void review(h, decision)} onOpen={() => onOpen(h.sourceConversationId)} />)}</div>}
  </details>;
}
function HandoffCard({ handoff, parent, note, setNote, busy, disabled, onReview, onOpen }: {
  handoff: Handoff; parent: boolean; note: string; setNote: (value: string) => void; busy: boolean; disabled: boolean;
  onReview: (decision: 'accepted' | 'needs-changes') => void; onOpen: () => void;
}) {
  const decision = handoff.decisions.at(-1);
  return <article className="branch-handoff-card"><header><button type="button" onClick={onOpen}>{parent ? handoff.sourceTitle : 'Parent conversation'}</button><span className={'branch-status is-' + (handoff.freshness === 'stale' ? 'stale' : handoff.status)}>{handoff.freshness === 'stale' ? 'Stale' : handoff.status}</span></header><p translate="no">{handoff.summary}</p>
    <small><span>Source</span> {handoff.sourceTurnId} · <span>{handoff.sourceState}</span>{handoff.sourceAdvanced && <> · <span>Child has newer messages</span></>}</small>
    {!!handoff.evidence.length && <ul>{handoff.evidence.map(file => <li key={file.path}>{file.path} · {file.sha256.slice(0, 12)} · {file.state}</li>)}</ul>}
    {decision?.note && <blockquote translate="no">{decision.note}</blockquote>}
    {!parent && <><label>Review note<textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Explain what to revise or verify" /></label><div className="branch-review-actions"><button type="button" className="small-button" disabled={disabled || busy || handoff.freshness !== 'current'} title={handoff.freshness !== 'current' ? 'The source message or one of its files changed. Request an updated result.' : ''} onClick={() => onReview('accepted')}>{busy ? 'Reviewing…' : 'Accept result'}</button><button type="button" className="small-button" disabled={disabled || busy || !note.trim()} onClick={() => onReview('needs-changes')}>Request changes</button></div>{handoff.freshness === 'stale' && <small className="branch-stale">Source message or file changed. Ask the child to submit an updated result.</small>}</>}
  </article>;
}
