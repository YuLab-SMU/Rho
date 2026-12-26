import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { changedFields, literalAssignment } from '../src/graph-findings.js';
import type { Claim, WorkLayers, WorkNode } from '../src/work-layers.js';
import { ColumnCheck } from './column-check.js';
import { Icon } from './icons.js';
import { readPreview, readText } from './previews.js';
import { fileRef, observations, observed, reviewPath, type Entry } from '../src/recorded-files.js';
import { Reader } from './result-reader.js';
import './graph-findings.css';

type Project = { client: BrowserClient; snapshot: WorkspaceSnapshot };
type Props = Project & {
  modes: ReactNode;
  layers: WorkLayers; lines: WorkNode[];
  lineId: string; claimId: string;
  onLine: (id: string) => void; onClaim: (id: string) => void;
  onTrace: (id: string) => void; onReview?: (id: string) => void;
};
type Open = (item: Entry) => void;
const basename = (path: string) => path.split('/').at(-1);
const clean = (text: string) => text.replace(/`([^`]+)`/g, '$1');
const date = (item: Entry) => new Date(observed(item)).toLocaleString('en', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'
});
const caution = (claim: Claim) => {
  const files = claim.trace?.files ?? [];
  const unverified = files.filter(f => f.later === 'unverified').map(f => basename(f.path)).filter(Boolean);
  if (unverified.length) return `${unverified.slice(0, 2).join(', ')} missing or unverified`;
  const changed = files.filter(f => f.later).map(f => basename(f.path)).filter(Boolean);
  if (changed.length) return `${changed.slice(0, 2).join(', ')}${changed.length > 2 ? ` +${changed.length - 2}` : ''} changed since this note`;
  return '';
};

function numericDelta(earlier: string, later: string): string | null {
  const numPattern = /^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i;
  if (!numPattern.test(earlier.trim()) || !numPattern.test(later.trim())) return null;
  const a = Number(earlier), b = Number(later);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return null;
  const diff = b - a;
  const fmt = (n: number) => Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(3)));
  const sign = diff > 0 ? '+' : '−';
  const pct = a !== 0 ? Math.round((diff / Math.abs(a)) * 1000) / 10 : null;
  const pctText = pct !== null && Number.isFinite(pct) && Math.abs(pct) < 10000 ? ` (${diff > 0 ? '+' : '−'}${Math.abs(pct)}%)` : '';
  return `${sign}${fmt(Math.abs(diff))}${pctText}`;
}

function FileChanges({ client, snapshot, pair, open, text }: Project & {
  pair: [Entry, Entry]; open: Open; text: string;
}) {
  const [later, earlier] = pair;
  const [changes, setChanges] = useState<ReturnType<typeof changedFields> | null>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([earlier, later].map(resource =>
      readText(client, snapshot, { resource, path: reviewPath(resource) })
    )).then(([a, b]) => {
      if (live) setChanges(a && b && !a.cut && !b.cut ? changedFields(a.text, b.text) : null);
    }).catch(() => { if (live) setChanges(null); });
    return () => { live = false; };
  }, [earlier.id, earlier.version, later.id, later.version]);
  // Put the exact numbers a reader is looking for first. This is ordering
  // only. The full set of changed top-level fields is still available.
  const numbers = new Set(text.match(/(?<![A-Za-z_\d])-?\d+(?:\.\d+)?/g));
  const weight = (row: NonNullable<typeof changes>[number]) =>
    Number(numbers.has(row.earlier)) + Number(numbers.has(row.later));
  const sorted = changes?.slice().sort((a, b) => weight(b) - weight(a) ||
    (a.earlier.length + a.later.length) - (b.earlier.length + b.later.length));
  return <div className="finding-changes">
    <div className="finding-filename" title={reviewPath(later)}>
      <Icon name="braces" size={16} />{basename(reviewPath(later))}
    </div>
    <table>
      <thead><tr><th>Changed field</th>{[earlier, later].map((item, i) => <th key={item.version}>
        <button title={date(item)} onClick={() => open(item)}>{i ? 'Later' : 'Earlier'}
          <small>{item.version.slice(0, 8)}</small></button>
      </th>)}</tr></thead>
      <tbody>{(expanded ? sorted : sorted?.slice(0, 4))?.map(row => {
        const delta = numericDelta(row.earlier, row.later);
        return <tr key={row.field} className={Math.max(row.earlier.length, row.later.length) > 22 ? 'long-values' : ''}>
          <th>{row.field}</th><td>{row.earlier}</td><td>{row.later}{delta && <small className="finding-delta">{delta}</small>}</td></tr>;
      })}</tbody>
    </table>
    {sorted?.length ? sorted.length > 4 && <button className="finding-more" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer fields' : 'Show all ' + sorted.length + ' changed fields'}</button>
      : <p>{changes === undefined ? 'Reading recorded versions…' : changes === null
        ? 'Comparison unavailable. Open either version above.' : 'No comparable top-level values changed.'}</p>}
  </div>;
}

function RecordedFigure({ group, client, snapshot, open }: Project & { group: Entry[]; open: Open }) {
  const [past, setPast] = useState(false);
  const item = group[past && group[1] ? 1 : 0]!;
  const [image, setImage] = useState<{ item: Entry; url: string }>();
  useEffect(() => {
    let live = true;
    void readPreview(client, snapshot, { path: reviewPath(item), resource: item, bytes: item.bytes })
      .then(result => { if (live) setImage({ item, url: result.kind === 'image' ? result.url : '' }); });
    return () => { live = false; };
  }, [item.id, item.version, snapshot.project.id]);
  const loaded = image?.item.version === item.version && image.item.id === item.id;
  return <div className="finding-figure">
    <div className="finding-filename"><Icon name="image" size={16} />
      <span title={reviewPath(item)}>{basename(reviewPath(item))}</span>
      {group.length > 1 && <button onClick={() => setPast(!past)}>{past ? 'Later figure' : 'Earlier figure'}</button>}
    </div>
    <button className="finding-image" onClick={() => open(item)} aria-label={'Open figure ' + reviewPath(item)}>
      {loaded && image.url ? <img src={image.url} alt="" /> : loaded ? 'Open recorded figure' : 'Reading figure…'}
    </button>
    <small>{date(item)} · {item.version.slice(0, 8)}</small>
  </div>;
}

const checkLabels = { match: 'Checked fields agree', conflict: 'Conflicting evidence', unknown: 'Check incomplete' };

type Support = RhoOutput<'graph.read'>['execution'];

type Comparison = NonNullable<NonNullable<Support>['comparisons']>[number];
type Change = Comparison['changes'][number];

function dependencyLabel(kind: Change['kind']) {
  return kind === 'file' ? 'File ' : kind === 'child' ? 'Rscript child ' :
    kind === 'function' ? 'Called function ' : kind === 'library' ? 'Library for ' :
    kind === 'native' ? 'Loaded binary for ' : kind === 'package' ? 'Package ' : kind === 'setting' ? 'Setting ' : '';
}

function RunChanges({ comparisons, groups, open, path }: {
  comparisons: Comparison[]; groups: Map<string, Entry[]>; open: Open; path: string;
}) {
  const value = ({ kind, name }: Change, fact: Change['before']) => {
    if (!fact) return <span data-status="unknown">No record</span>;
    const saved = (kind === 'file' || kind === 'child') && groups.get(name)?.find(r => r.version === fact.sha256);
    const label = [fact.version, fact.sha256?.slice(0, 8)].filter(Boolean).join(' · ');
    return saved ? <button title={name + ' · ' + saved.version} onClick={() => open(saved)}>{label}</button>
      : <span title={fact.sha256 ?? undefined}>{label}</span>;
  };
  const run = (r: Comparison['from']) => {
    const table = groups.get(path)?.find(v => v.version === r.outputSha256);
    return <><b title={r.acceptedAt + ' · ' + r.requestId}>{r.operationId}</b>
      {table && <> <button title={'Open table · ' + table.version} onClick={() => open(table)}>{table.version.slice(0, 8)}</button></>}</>;
  };
  const allPartial = comparisons.length > 1 && comparisons.every(pair => pair.coverage === 'partial');
  return <div className="finding-history">
    <strong>Run comparisons · Same script and arguments</strong>
    <p>In request order. Differences alone cannot prove the cause.</p>
    {comparisons.some(pair => pair.changes.some(c => c.kind === 'native')) &&
      <p>A loaded binary does not identify the native routine that ran.</p>}
    {allPartial && <div data-status="unknown">Partial comparisons. Some versions are missing in every pair.</div>}
    {comparisons.map(pair => <div key={pair.from.requestId + pair.to.requestId + pair.output}>
      {run(pair.from)} → {run(pair.to)} · <span title={pair.from.outputSha256 + ' → ' + pair.to.outputSha256}>
        {pair.outputChanged ? 'Output changed' : 'Same output'}</span>
      {pair.changes.map(c => <div key={JSON.stringify([c.observed, c.via, c.kind, c.name])}>
        <span>{c.observed ? 'Observed · ' : ''}{dependencyLabel(c.kind)}{c.name}</span>
        {' · '}{value(c, c.before)} → {value(c, c.after)}
        {c.via && <div>Via {c.via.join(' → ')}</div>}
      </div>)}
      {!allPartial && pair.coverage === 'partial' && <div data-status="unknown">Partial comparison. Some versions are missing.</div>}
      {pair.coverage === 'unknown' ? <div data-status="unknown">Dependency comparison unavailable.</div>
        : !pair.changes.length && (pair.outputChanged
          ? <div data-status="unknown">The recorded facts do not explain the change.</div>
          : <div>No recorded difference.</div>)}
    </div>)}
  </div>;
}

function Execution({ client, projectId, path, sha, groups, open, cursor }: {
  cursor: number; client: BrowserClient; projectId: string; path: string; sha: string; groups: Map<string, Entry[]>; open: Open;
}) {
  const [result, setResult] = useState<Support | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void client.call('graph.read', { projectId, mode: 'support', path }).then(
      r => { if (live) setResult(r.execution ?? null); },
      () => { if (live) setResult(null); });
    return () => { live = false; };
  }, [client, projectId, path, sha, attempt, cursor]);
  const version = (name: string | null, recorded: string, current: string | null, label: string) => {
    const saved = name && groups.get(name)?.find(r => r.version === recorded);
    const title = (name ? basename(name) : label) + ' · ' + recorded.slice(0, 8);
    return <>{saved ? <button title={recorded} onClick={() => open(saved)}>{title}</button>
      : <span title={recorded}>{title}</span>}
      {!current ? ' · Current version unknown' : current !== recorded
        ? <strong data-status="conflict" title={current}> · Current {current.slice(0, 8)}</strong> : ' · Unchanged'}</>;
  };
  return <div className="finding-runs">
    <strong>Checked outputs</strong>
    {result === undefined ? <p>Looking for matching bytes…</p> : !result || result.path !== path || result.sha256 !== sha
      ? <p data-status="unknown">Run history unavailable for this table version. <button onClick={() => { setResult(undefined); setAttempt(a => a + 1); }}>Try again</button></p>
      : <>
        {result.matches.length === 0 && <p>No matching output in the checked records.</p>}
        {result.matches.map(run => <div key={run.requestId + '/' + run.output}>
          <b title={run.requestId}>{run.operationId}</b> · Same bytes as {sha.slice(0, 8)}
          <div>Run script · {version(run.script, run.scriptSha256, run.currentScriptSha256, 'Source')}</div>
          {run.inputs.map(i => {
            const observed = run.observation?.inputs.find(v => v.argument === i.argument);
            return <div key={i.argument}>
              {observed ? 'Observed CSV read' : i.reportedSha256 === i.version ? 'Script reports reading' : 'Supplied input'}
              {' · '}{version(i.path, i.version, i.currentSha256, 'Argument ' + i.argument)}
              {observed && observed.sha256 !== i.version && <strong data-status="conflict"> · Observed bytes differ</strong>}
              {i.reportedSha256 && i.reportedSha256 !== i.version && <strong data-status="conflict"> · Reported read differs</strong>}
              {!i.reportedSha256 && !observed && ' · Read unknown'}</div>;
          })}
          {run.observation && <details><summary>Runtime observations</summary>
            <div>R {run.observation.runtime.version} · {run.observation.runtime.platform}</div>
            {run.observation.items.map(item => {
              const saved = (item.kind === 'file' || item.kind === 'child') &&
                groups.get(item.name)?.find(v => v.version === item.sha256);
              return <div key={JSON.stringify([item.via, item.kind, item.name])}>{dependencyLabel(item.kind)}
                {saved ? <button title={saved.version} onClick={() => open(saved)}>{item.name} · {saved.version.slice(0, 8)}</button>
                  : <span title={item.sha256 ?? undefined}>{item.name} · {item.version ?? item.sha256?.slice(0, 8)}</span>}
                {item.via && <div>Via {item.via.join(' → ')}</div>}</div>;
            })}
            {run.observation.partial && <strong data-status="unknown">Some observations are missing.</strong>}
            {run.observation.items.some(item => item.kind === 'function') &&
              <p>Function hashes cover the arguments as defined and the body. Values in the enclosing environment are not included.</p>}
            <p>Selected R calls, newly loaded namespaces and public settings only. Child activity and other reads may be missing.</p>
          </details>}
          {run.runtime ? <div>Script reports R {run.runtime.version} · {run.runtime.platform}</div>
            : !run.observation && <div>Runtime unknown</div>}
          {run.report === 'conflict' && <strong data-status="conflict">Script report conflicts with the run record.</strong>}
          {run.dependencies ? <details><summary>Reported dependencies</summary>
            {run.dependencies.files.map(f => <div key={f.path}>File · {version(f.path, f.sha256, f.currentSha256, 'Helper')}</div>)}
            {run.dependencies.packages.map(p => <div key={'package/' + p.name}>Package · {p.name} {p.version}
              {p.sha256 && <span title={p.sha256}> · {p.sha256.slice(0, 8)}</span>}</div>)}
            {run.dependencies.settings.map(s => <div key={'setting/' + s.name} title={s.sha256}>Setting · {s.name} · {s.sha256.slice(0, 8)}</div>)}
            <p>The script may use other dependencies.</p>
          </details> : <div data-status={run.observation && !run.dependencyIssue ? undefined : 'unknown'}>{run.dependencyIssue === 'limit' ? 'Dependency report exceeds the limit.'
            : run.dependencyIssue === 'invalid' ? 'Invalid dependency report.' : run.observation ? 'No script dependency report.' : 'Dependencies unknown.'}</div>}
          <details><summary>Run details</summary>
            <div>Request · {run.requestId}</div><div>Script · {run.scriptSha256}</div>
            <div>Submitted code · {run.codeSha256}</div>
            {run.inputs.map(i => <div key={i.argument}>Argument {i.argument} · {i.version}
              {run.observation?.inputs.filter(x => x.argument === i.argument).map(x =>
                <div key={x.argument}>Observed · {x.sha256}</div>)}
              {i.reportedSha256 && i.reportedSha256 !== i.version && <div>Reported · {i.reportedSha256}</div>}</div>)}
            <div>Executor configuration · {run.executorConfigSha256}</div>
            <div>Output · {run.output} · {sha}</div><div>Checked · {run.checkedAt}</div>
          </details>
        </div>)}
        {!!result.comparisons?.length && <RunChanges path={path} comparisons={result.comparisons} groups={groups} open={open} />}
        {result.truncated && <p data-status="unknown">Partial history: Rho skipped some records or files past its scan limit.</p>}
        {!!result.matches.length && <p>Matching bytes cannot identify who wrote this copy.</p>}
      </>}
  </div>;
}

function FindingComparison({ claim, groups, open, client, projectId, cursor }: {
  client: BrowserClient; projectId: string; cursor: number;
  claim: Claim; groups: Map<string, Entry[]>; open: Open;
}) {
  const check = claim.consistency!;
  const tableSha = claim.trace?.files.find(f => f.path === check.table)?.currentSha256;
  function version(path: string, name: string, sha = claim.trace?.files.find(f => f.path === path)?.currentSha256) {
    if (!sha) return <span>{name} · no digest</span>;
    const item = groups.get(path)?.find(v => v.version === sha);
    const title = name + ' · ' + sha.slice(0, 8);
    return item ? <button title={path + ' · ' + sha} onClick={() => open(item)}>{title}</button>
      : <span title={path + ' · ' + sha}>{title}</span>;
  }
  return <section className="finding-check" aria-label="Finding check">
    <h3 data-status={check.status}>{checkLabels[check.status]}</h3>
    {!!check.fields.length && <table>
      <thead><tr><th>Field</th><th>{version('project-notes.md', 'Notes', check.notesSha256)}</th>
        <th>{version(check.table!, 'Table')}</th><th>Comparison</th></tr></thead>
      <tbody>{check.fields.map(f => <tr key={f.field} data-status={f.status}>
        <th scope="row">{f.field}</th><td>{f.reported}</td><td>{f.actual ?? '—'}</td>
        <td>{{ match: 'Same', conflict: 'Differs', unknown: 'Unknown' }[f.status]}</td>
      </tr>)}</tbody>
    </table>}
    {check.table && tableSha && <Execution key={projectId + '/' + check.table + '/' + tableSha}
      client={client} projectId={projectId} cursor={cursor} path={check.table} sha={tableSha} groups={groups} open={open} />}
    {!!check.declarations.length && <div className="finding-declarations">
      <strong>Declared filter</strong>
      {check.declarations.map(d => {
        const differs = [d.report === 'conflict' && 'notes', d.table === 'conflict' && 'table'].filter(Boolean);
        return <span key={d.path}>{version(d.path, basename(d.path)!)} <b>{d.actual ?? 'Unknown'}</b>
          {!!differs.length && <span data-status="conflict"> · Differs from {differs.join(' and ')}</span>}</span>;
      })}
    </div>}
    {check.problems.map(message => <p data-status="unknown" key={message}>{message}</p>)}
    <p>Compared with saved files.{!!check.declarations.length && ' Script declarations do not confirm a run.'}</p>
  </section>;
}

function Evidence({ client, snapshot, claim, onTrace }: Project & { claim: Claim; onTrace: (id: string) => void }) {
  const [selected, setSelected] = useState<Entry>();
  const groups = useMemo(() => observations(snapshot.resources), [snapshot.resources]);
  const check = claim.consistency;
  const paths = [...new Set([...claim.paths, ...(check?.inputs ?? [])])];
  const files = paths.map(path => {
    const trace = claim.trace?.files.find(file => file.path === path);
    const versions = groups.get(path) ?? [];
    const match = versions.find(item => item.version === trace?.boundSha256);
    return { path, trace, versions, match };
  });
  const pairs = files.filter(f => f.versions.length > 1 && observed(f.versions[0]) > observed(f.versions[1]));
  const json = pairs.filter(f => /\.json$/i.test(f.path))
    .sort((a, b) => observed(b.versions[0]) - observed(a.versions[0]))[0];
  const figure = files.find(f => f.versions.length && /\.(png|jpe?g|svg)$/i.test(f.path));
  const [picked, setPicked] = useState('');
  const chosen = pairs.find(f => f.path === picked && /\.json$/i.test(f.path)) ?? json;
  const assignment = !check && literalAssignment(clean(claim.text));
  const delimited = files.filter(f => f.versions.length && /\.(csv|tsv)$/i.test(f.path));
  const traced = files.filter(f => f.trace?.kept).length;
  const matched = files.filter(f => f.match).length;
  return <div className="finding-evidence" tabIndex={-1} role="region" aria-label="File history">
    <div className="findings-heading"><h2>{check ? 'Finding check' : 'File history'}</h2>
      <button onClick={() => onTrace(claim.id)}>Trace on map <Icon name="graph" size={15} /></button>
    </div>
    <p className="related-finding">{clean(claim.text)}</p>
    {check && <FindingComparison claim={claim} cursor={refreshKey(snapshot, 'document.changed', 'resource.changed', 'annotation.changed')} client={client} projectId={snapshot.project.id} groups={groups} open={setSelected} />}
    {!check && <p className="finding-caption">{!paths.length ? 'This note names no files.' : traced
      ? 'Versions traced for ' + traced + ' of ' + files.length + ' paths. Open the file list to inspect them.'
      : matched ? 'Saved copies match the bytes recorded with this note for ' + matched + ' of ' + files.length + ' paths. This does not identify the producer.'
      : 'No exact version traced to this note. Captures are grouped by file path.'}</p>}
    {assignment && !!delimited.length && <ColumnCheck client={client} projectId={snapshot.project.id}
      field={assignment.field} value={assignment.value} entries={delimited.map(f => f.versions)} open={setSelected} />}
    {chosen && <FileChanges key={chosen.versions[0].id + chosen.versions[1].id}
      client={client} snapshot={snapshot} pair={[chosen.versions[0], chosen.versions[1]]} open={setSelected} text={claim.text} />}
    {figure && <RecordedFigure key={figure.path} group={figure.versions.length > 1 && observed(figure.versions[0]) === observed(figure.versions[1]) ? figure.versions.slice(0, 1) : figure.versions} client={client} snapshot={snapshot} open={setSelected} />}
    {files.length > 0 && <details className="finding-files" open={!chosen && !figure}>
      <summary>{check ? 'File history · ' + files.length : files.length === 1 ? 'File named in the notes' : files.length + ' files named in the notes'}</summary>
      {files.map(({ path, trace, versions, match }) => {
        const ref = trace?.kept?.resource;
        const tracedItem = ref && snapshot.resources.find(item => item.id === ref.id && item.version === ref.version);
        return <div key={path}>
          <strong>{path}{check?.inputs.includes(path) && ' · declared input'}</strong>
          {check && <span>Recorded {trace?.boundSha256?.slice(0, 8) ?? 'unknown'} · Current {trace?.currentSha256?.slice(0, 8) ?? 'unknown'}</span>}
          {trace?.later && <span>{trace.later === 'unverified' ? 'Unverified' : 'Changed later'}</span>}
          {tracedItem && <button onClick={() => setSelected(tracedItem)}>Open traced version · {tracedItem.version.slice(0, 8)}</button>}
          {match && match.version !== tracedItem?.version && <button onClick={() => setSelected(match)}>{check ? 'Open recorded version' : 'Open matching version'} · {match.version.slice(0, 8)}</button>}
          {versions.slice(0, 2).filter(item => item.version !== tracedItem?.version && item.version !== match?.version)
            .map(item => <button key={item.version} onClick={() => setSelected(item)} className="open-capture">
              Open saved version <span>{date(item)} · {item.version.slice(0, 8)}</span>
            </button>)}
          {pairs.some(f => f.path === path) && /\.json$/i.test(path) &&
            <button disabled={chosen?.path === path} onClick={() => setPicked(path)}>Compare</button>}
          {!versions.length && !tracedItem && <span>No dated capture here</span>}
        </div>;
      })}
    </details>}
    {selected && <Reader selected={fileRef(selected)} snapshot={snapshot} client={client} close={() => setSelected(undefined)} />}
  </div>;
}

export function Findings({ modes, client, snapshot, layers, lines, lineId, claimId, onLine, onClaim, onReview, onTrace }: Props) {
  const ids = new Set(layers.claims.map(c => c.line));
  const choices = lines.filter(line => ids.has(line.id)).sort((a, b) => b.end - a.end);
  const line = choices.find(item => item.id === lineId) ?? choices[0]!;
  const statements = line.section?.statements ?? [];
  const question = statements.find(s => s.kind === 'question');
  const todos = statements.filter(s => s.kind === 'todo' && !s.done);
  const claims = layers.claims.filter(c => c.line === line.id);
  const selected = claims.find(c => c.id === claimId) ?? claims.find(c => c.kind === 'finding') ?? claims[0]!;
  const reviews = snapshot.annotations as unknown as RhoOutput<'annotation.list'>;
  const review = snapshot.catalog.operations.some(op => op.method === 'annotation.read' &&
    op.authorized && op.state === 'available') ? reviews.at(-1) : undefined;
  const [all, setAll] = useState(false);
  function list(kind: Claim['kind']) {
    const items = claims.filter(c => c.kind === kind);
    if (!items.length) return null;
    return <div className="finding-list">
      <h2>{kind === 'finding' ? 'Reported findings' : 'Choices'} <span>{items.length}</span></h2>
      {(all ? items : items.slice(0, 5)).map(item => <button key={item.id}
        aria-pressed={selected.id === item.id} onClick={e => {
          const page = e.currentTarget.closest('.findings-scroll');
          onClaim(item.id);
          if (page && page.clientWidth <= 780) requestAnimationFrame(() => {
            const panel = page.querySelector<HTMLElement>('.finding-evidence');
            panel?.focus({ preventScroll: true });
            panel?.scrollIntoView({ block: 'start' });
          });
        }}>
        <span>{clean(item.text)}
          {item.consistency && <small data-status={item.consistency.status}>{checkLabels[item.consistency.status]}</small>}
          {caution(item) && <small>{caution(item)}</small>}</span>
        <Icon name="chevron" size={15} />
      </button>)}
      {!all && items.length > 5 && <button className="finding-more" onClick={() => setAll(true)}>Show all {items.length}</button>}
    </div>;
  }
  return <div className="findings-scroll">
    <div className="findings-page">
      <header>
        <div className="findings-head">
          {modes}
          {choices.length > 1 && <select aria-label="Line of work" value={line.id} onChange={e => onLine(e.target.value)}>
            {choices.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>}
          <span>From project notes</span>
        </div>
        <div className="finding-kicker">{question ? 'Question' : 'Line of work'}</div>
        <h2>{clean(question?.text || line.title)}</h2>
      </header>
      {(!!todos.length || (review && onReview)) && <div className="finding-next">
        {!!todos.length && <div><Icon name="list" size={17} /><span><strong>To do</strong> {todos.map(todo => todo.text).join(' · ')}</span></div>}
        {review && onReview && <button onClick={() => onReview(review.annotationId)}>
          <Icon name="question" size={17} />Project review <Icon name="chevron" size={14} /></button>}
      </div>}
      <div className="finding-columns">
        <div>{list('finding')}{list('choice')}</div>
        <Evidence key={selected.id} client={client} snapshot={snapshot} claim={selected} onTrace={onTrace} />
      </div>
    </div>
  </div>;
}
