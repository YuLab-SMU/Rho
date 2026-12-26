import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { NotesBranchesOutput, NotesMergeInput, NotesMergeOutput } from '../src/contracts/contract.generated.js';
import { reviewPath, type Ref } from '../src/recorded-files.js';
import { ReviewDialog } from './review-dialog.js';
import { Snapshot } from './snapshot.js';

type Props = { client: BrowserClient; snapshot: WorkspaceSnapshot };
type Review = NonNullable<NotesBranchesOutput['review']>;
type Choice = NonNullable<NotesMergeInput['choices']>[number];
const summary = (review: Review) => {
  const n = review.branches.length, conflicts = review.lines.filter(line => line.conflict).length;
  return n + (n === 1 ? ' branch' : ' branches') + ' · ' +
    (review.blocked ? uiText("Check original lines") : conflicts ? conflicts + (conflicts === 1 ? ' conflict' : ' conflicts') : uiText("Ready to review"));
};
const status = { get saved() { return uiText("Saved"); }, get dismissed() { return uiText("Closed without edits"); }, get unchanged() { return uiText("Kept current notes"); },
  get applied() { return uiText("Applied to the buffer. Disk save unconfirmed"); }, get unknown() { return uiText("Outcome unknown. Check document history"); } };

function Originals({ branches, snapshot, client }: Props & { branches: Review['branches'] }) {
  const [selected, select] = useState<Ref | null>(null);
  const label = (ref: Ref) => {
    const file = snapshot.resources.find(r => r.id === ref.id && r.version === ref.version);
    return file ? reviewPath(file) : ref.id.slice(0, 12);
  };
  return <details className="branch-originals">
    <summary>{uiText("Original proposals and sources")}</summary>
    <small>{uiText("Check each claim against the cited version. A citation alone does not verify it.")}</small>
    {branches.map(b => <section key={b.changeId}>
      <strong>{b.label} · {b.changeId}</strong>
      <small>{b.author} · {b.at}</small>
      {b.changes.map(c => <p key={c.line}><small>{uiText("Line")} {c.line} · {c.before}</small>{c.text}</p>)}
      {b.sources.map(ref => <button key={ref.id} onClick={() => select(ref)}>{label(ref)} · {ref.version.slice(0, 8)}</button>)}
    </section>)}
    {selected && <ReviewDialog label={uiText("Branch source")} onClose={() => select(null)}>
      <button onClick={() => select(null)}>{uiText("Back to branches")}</button>
      <h3>{label(selected)}</h3>
      <Snapshot client={client} projectId={snapshot.project.id} resource={selected} path={label(selected)} />
    </ReviewDialog>}
  </details>;
}

function History({ history, ...props }: Props & Pick<NotesBranchesOutput, 'history'>) {
  return <>{[...history].reverse().map(({ decision: d, branches, baseVersion, baseDigest, baseRevision }, index) =>
    <details className="branch-record" key={d.changeId} open={index === 0}>
      <summary>{status[d.status]} · v{d.version} · {d.label === 'browser:local' ? uiText("Local reviewer") : d.label}</summary>
      <p>{d.reason}</p>
      <small>{d.author} · {d.at} · {d.changeId}</small>
      {d.results.map(r => <p key={r.line}><small>{uiText("Line")} {r.line} · {r.source} {r.branchIds.join(', ')}</small>
        {r.current !== r.text && <small>{uiText("Replaced ·")} {r.current}</small>}{r.text}</p>)}
      <Originals {...props} branches={branches} />
      <details><summary>{uiText("Version history")}</summary>
        <small>{uiText("Base v")}{baseVersion} {uiText("· revision")} {baseRevision} · {baseDigest}</small>
        <small>{uiText("Before v")}{d.beforeVersion} · {d.beforeDigest}</small>
        <small>{uiText("After v")}{d.version} · {d.afterDigest}</small>
        {d.editId && <small>{uiText("Document edit ·")} {d.editId}</small>}
      </details>
    </details>)}</>;
}

function Decide({ review, latest, reload, finish, ...props }: Props & {
  review: Review; latest?: string; reload: () => void; finish: (decision: NotesMergeOutput) => void;
}) {
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [reason, setReason] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [dismiss, setDismiss] = useState(false);
  const [request, setRequest] = useState<NotesMergeInput | null>(null);
  const [confirmed, setConfirmed] = useState(review.preview);
  const stale = latest !== review.preview;
  const recheck = confirmed !== review.preview;
  useEffect(() => { setError(''); setDismiss(false); }, [review.preview]);
  const ready = review.lines.every(({ line, conflict }) => {
    const choice = choices[line];
    return choice ? !('text' in choice) || choice.text.trim() : !conflict;
  });
  const canMerge = props.snapshot.catalog.operations.some(o => o.method === 'notes.merge' && o.authorized && o.state === 'available');
  async function decide() {
    const input = request ?? { changeId: 'merge-' + crypto.randomUUID(), projectId: props.snapshot.project.id,
      reason, preview: review.preview, ...(dismiss ? { dismiss: true as const } : { choices: Object.values(choices) }) };
    setBusy(true); setError(''); setRequest(input);
    try { finish(await props.client.call('notes.merge', input)); }
    catch (e) {
      if ((e as { error?: { kind?: string } }).error?.kind) setRequest(null);
      setError(e instanceof Error ? e.message : uiText("The decision could not be confirmed."));
    } finally { setBusy(false); }
  }
  return <>
    <p className="branch-context">{summary(review)} {uiText("· Line numbers from base v")}{review.baseVersion} {uiText("· Current v")}{review.version}</p>
    {review.blocked && <p role="alert">{review.blocked}</p>}
    {review.dirty && <p role="alert">{uiText("Finish saving the shared draft before merging.")}</p>}
    <div className="branch-rows">{review.lines.map(({ line, before, current, conflict }) => {
      const choice = choices[line];
      const pick = (value: Choice | undefined) => {
        const copy = { ...choices };
        if (value) copy[line] = value; else delete copy[line];
        setChoices(copy);
      };
      const options = review.branches.flatMap(b => b.changes.filter(c => c.line === line).map(c => ({ ...c, id: b.changeId, label: b.label })));
      const displayed = conflict ? options : [{ ...options[0], label: options.map(o => o.label).join(', '), id: options.map(o => o.id).join(', ') }];
      return <fieldset key={line} disabled={busy || !!request || dismiss || !canMerge} data-conflict={conflict}>
        <legend>{uiText("Line")} {line} · {conflict ? uiText("Choose a resolution") : uiText("Compatible")}</legend>
        {current !== before && <small>{uiText("Original ·")} {before}</small>}
        <div className="branch-options">
          {displayed.map(o => <label key={o.id}>
            <input type="radio" name={'line-' + line} checked={choice && 'branchId' in choice ? choice.branchId === o.id : !choice && !conflict}
              onChange={() => pick(conflict ? { line, branchId: o.id } : undefined)} />
            <span><strong>{o.label} · {o.id}</strong>{o.text}</span>
          </label>)}
        </div>
        <div className="branch-alternatives">
          <label><input type="radio" name={'line-' + line} checked={!!choice && 'current' in choice} onChange={() => pick({ line, current: true })} />{uiText("Keep current ·")} {current || uiText("(empty)")}</label>
          <label><input type="radio" name={'line-' + line} checked={!!choice && 'text' in choice} onChange={() => pick({ line, text: '' })} />{uiText("Write a resolution")}</label>
        </div>
        {choice && 'text' in choice && <input className="branch-text" aria-label={(uiText("Resolution for line") + " ") + line} maxLength={4096}
          value={choice.text} onChange={e => pick({ line, text: e.target.value })} />}
      </fieldset>;
    })}</div>
    <Originals {...props} branches={review.branches} />
    {canMerge && <>
      <label className="branch-why">{uiText("Reason for this decision")}
        <input className="branch-text" disabled={busy || !!request} maxLength={1024} value={reason} onChange={e => setReason(e.target.value)} />
      </label>
      {error && <p role="alert">{error} <button onClick={reload}>{uiText("Check latest review")}</button></p>}
      {stale && <p role="alert">{uiText("The notes or proposals changed.")} <button onClick={reload}>{uiText("Reload comparison")}</button></p>}
      {recheck && !stale && <label className="branch-recheck"><input type="checkbox" checked={false}
        onChange={() => setConfirmed(review.preview)} />{uiText("I checked my choices against the updated comparison")}</label>}
      <footer>
        <label><input type="checkbox" checked={dismiss} disabled={busy || !!request} onChange={e => setDismiss(e.target.checked)} />{uiText("Close without editing")}</label>
        <button className="branch-submit" disabled={busy || !request && (stale || recheck || !reason.trim() || !dismiss && (!ready || review.dirty || !!review.blocked))} onClick={() => void decide()}>
          {busy ? uiText("Recording…") : request ? uiText("Retry original decision") : dismiss ? uiText("Record decision") : uiText("Merge into notes")}</button>
      </footer>
    </>}
  </>;
}

export function NoteBranches(props: Props) {
  const { client, snapshot } = props, projectId = snapshot.project.id;
  const enabled = snapshot.catalog.operations.some(o => o.method === 'notes.branches' && o.authorized && o.state === 'available');
  const [data, setData] = useState<NotesBranchesOutput | null>(null), [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0), [opened, setOpened] = useState<Review | 'history' | null>(null);
  const [decision, setDecision] = useState<NotesMergeOutput | null>(null);
  const reload = () => setRefresh(n => n + 1);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    client.call('notes.branches', { projectId }).then(result => {
      if (live) { setData(result); setError(''); }
    }, e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [client, projectId, refreshKey(snapshot, 'notes.changed', 'document.changed'), refresh, enabled]);
  if (!enabled || (!data?.review && !data?.history.length && !opened && !error && !decision)) return null;
  const { review, history = [] } = data ?? {};
  const close = () => { setOpened(null); setDecision(null); };
  const finish = (result: NotesMergeOutput) => { setDecision(result); setOpened('history'); reload(); };
  return <div className="branch-bar">
    {review && <button onClick={() => setOpened(review)}>{uiText("Review")} {summary(review)}</button>}
    {!!history.length && <button onClick={() => setOpened('history')}>{uiText("Decision history (")}{history.length})</button>}
    {error && <p role="alert">{error} <button onClick={reload}>{uiText("Retry")}</button></p>}
    {opened && <ReviewDialog label={uiText("Notes branches")} onClose={close}>
      <div className="branch-dialog">
        <header><h2>{opened === 'history' ? uiText("Decision history") : uiText("Review notes branches")}</h2>
          <button onClick={close}>{uiText("Close")}</button></header>
        {error && <p role="alert">{error} <button onClick={reload}>{uiText("Retry")}</button></p>}
        {decision && !history.some(h => h.decision.changeId === decision.changeId) && <p role="status">{status[decision.status]} · v{decision.version}</p>}
        {opened === 'history' ? <History {...props} history={history} /> :
          <Decide {...props} key={opened.branches[0].requestDigest} review={opened} latest={review?.preview}
            reload={() => { void client.call('notes.branches', { projectId }).then(next => {
              setData(next); setOpened(next.review ?? 'history'); setError('');
            }, e => setError(e.message)); }} finish={finish} />}
      </div>
    </ReviewDialog>}
  </div>;
}
