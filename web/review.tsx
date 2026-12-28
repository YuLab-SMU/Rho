import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { TextComparison } from '@rho-workspace/plugin-documents/ui';
import { useEffect, useState } from 'react';
import { ReviewPanel } from '@rho-workspace/plugin-annotations/ui';
import { TableComparison } from '@rho-workspace/plugin-tables/ui';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { AgentMarkdown } from './markdown.js';
import { Icon } from './icons.js';
import { size } from './project.js';
import { canCapture } from './canvas.js';
import { ReviewDialog } from './review-dialog.js';
import { ReviewMaterials } from './review-materials.js';
import { Reader, type ReaderProps } from './result-reader.js';
import type { Ref } from '../src/recorded-files.js';
import './review.css';
import { Snapshot } from './snapshot.js';
export default function Reviews({
  client,
  snapshot,
  principalId,
  annotationId,
  initialAnchor,
  onSent,
  canAsk,
  onBrowseFiles,
  onGraph,
  notesTitles,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  principalId?: string;
  annotationId?: string;
  initialAnchor?: any;
  onSent: (id: string) => void;
  canAsk: boolean;
  onBrowseFiles?: () => void;
  onGraph: (ref: { id: string; version: string }) => void;
  notesTitles?: ReadonlyMap<string, string>;
}) {
  const [selected, setSelected] = useState<{
      id: string;
      version: string;
    } | null>(null),
    [exporting, setExporting] = useState('');
  const conversations = (snapshot.conversations ?? []).map(c => {
    const mapped = notesTitles?.get(c.conversationId);
    return mapped ? { ...c, title: mapped } : c;
  });
  return (
    <>
      <ReviewPanel
        client={client}
        projectId={snapshot.project.id}
        principalId={principalId}
        annotationId={annotationId}
        initialAnchor={initialAnchor}
        threads={snapshot.annotations}
        resources={snapshot.resources}
        conversations={conversations}
        contexts={snapshot.contexts}
        onSent={onSent}
        canAsk={canAsk}
        emptyResults={onBrowseFiles && canCapture(snapshot) ? (
          <div className="review-start">
            <p>{uiText("No result versions yet. Open a CSV, image or PDF in Studio to keep a version, then return to Review to ask about it.")}</p>
            <button onClick={onBrowseFiles}>{uiText("Browse files")}</button>
          </div>
        ) : undefined}
        renderRelated={(thread, ask) => (
          <Related key={thread.annotationId} thread={thread}
            snapshot={snapshot} client={client} ask={ask} />
        )}
        onOpenResource={setSelected}
        onGraphResource={onGraph}
        renderText={(text) => <AgentMarkdown text={text} streaming={false} />}
        renderCodeChanges={(id) => (
          <CodeChanges
            client={client}
            projectId={snapshot.project.id}
            annotationId={id}
            cursor={refreshKey(snapshot, 'annotation.changed', 'document.changed', 'resource.changed', 'conversation.changed')}
          />
        )}
        renderComparison={(left, right) => (
          <TableComparison
            key={left.id + right.id}
            client={client}
            projectId={snapshot.project.id}
            left={left}
            right={right}
          />
        )}
        onExport={setExporting}
      />
      {selected && (
        <Reader selected={selected} snapshot={snapshot} client={client} close={() => setSelected(null)} />
      )}
      {exporting && (
        <EvidenceExport
          client={client}
          projectId={snapshot.project.id}
          annotationId={exporting}
          onClose={() => setExporting('')}
        />
      )}
    </>
  );
}
function Related({ client, snapshot, thread, ask }: ReaderProps & {
  thread: React.ComponentProps<typeof ReviewMaterials>['thread'];
}) {
  const [selected, setSelected] = useState<Ref | null>(null);
  return <>
    <ReviewMaterials thread={thread} snapshot={snapshot} client={client} open={setSelected} />
    {selected && <Reader selected={selected} snapshot={snapshot} client={client} ask={ask} onSelect={setSelected} close={() => setSelected(null)} />}
  </>;
}
function translateEvidenceGap(gap: string): string {
  const excluded = gap.match(/^(.+): known connection or credential file excluded from the default selection\.$/);
  if (excluded) return uiText("{0}: known connection or credential file excluded from the default selection.", excluded[1]!);
  const older = gap.match(/^(\d+) older conversation records were outside the observation window\.$/);
  if (older) return uiText("{0} older conversation records were outside the observation window.", older[1]!);
  const unavailable = gap.match(/^Selected resource (.+) is unavailable\.$/);
  if (unavailable) return uiText("Selected resource {0} is unavailable.", unavailable[1]!);
  if (
    gap === 'No code version was explicitly retained or linked for this selection.'
    || gap === 'No captured Rho conversation turn explicitly references this review. Historical native activity is not reconstructed.'
    || gap === 'Further explicitly referenced resources exceed the 128 file limit.'
  ) return uiText(gap);
  return gap;
}

export function EvidenceExport({
  client,
  projectId,
  annotationId,
  onClose
}: {
  client: BrowserClient;
  projectId: string;
  annotationId: string;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<any>(null),
    [preview, setPreview] = useState<any>(null),
    [result, setResult] = useState<any>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  async function inspect() {
    setBusy(true);
    setError('');
    try {
      setPreview(
        await client.call('evidence.preview', { projectId, annotationId })
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    client.call('evidence.preview', { projectId, annotationId }).then(
      (value) => { if (active) setPreview(value); },
      (e: any) => { if (active) setError(e?.message ?? uiText("Could not load evidence preview.")); },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [client, projectId, annotationId]);
  async function save() {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      let intent;
      const key = 'rho.evidence.export:' + projectId + ':' + annotationId;
      try {
        intent = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      } catch {}
      if (!intent) {
        intent = {
          projectId,
          annotationId,
          expectedDigest: preview.digest,
          exportId: 'evidence-' + crypto.randomUUID()
        };
        sessionStorage.setItem(key, JSON.stringify(intent));
      }
      setResult(await client.call('evidence.export', intent));
      sessionStorage.removeItem(key);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function copyPath() {
    if (!result?.destination) return;
    try {
      await navigator.clipboard.writeText(result.destination + '/index.html');
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  }
  async function revealProject() {
    try {
      await client.call('project.reveal', { projectId });
    } catch {}
  }
  const decisions = preview?.thread?.decisions ?? [];
  return (
    <ReviewDialog label={uiText("Export evidence")} onClose={onClose}>
      <div className="ev-export">
        <header className="ev-export-head">
          <div>
            <h2>{uiText("Export read-only evidence")}</h2>
            <p className="ev-export-sub">
              {uiText("Only this question, its replies, decisions and explicitly linked\n        captured files are included. Completeness of the analysis evidence is not established.")}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label={uiText("Close export")} title={uiText("Close export")} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="ev-export-body">
          {error && <p className="ev-export-alert" role="alert"><Icon name="info" size={15} /><span>{error}</span></p>}
          {!preview && busy && <p className="ev-export-loading">{uiText("Reading included evidence…")}</p>}
          {preview && (
            <>
              <section className="ev-export-section">
                <div className="ev-export-section-head">
                  <h3>{uiText("Question and replies")}</h3>
                  <span>{preview.thread.messages.length}</span>
                </div>
                <div className="ev-export-messages">
                  {preview.thread.messages.map((m: any) => (
                    <div key={m.id} className="ev-export-message">
                      <AgentMarkdown text={m.draft.text} streaming={false} />
                    </div>
                  ))}
                </div>
              </section>
              {decisions.length > 0 && (
                <section className="ev-export-section">
                  <div className="ev-export-section-head">
                    <h3>{uiText("Human decisions")}</h3>
                    <span>{decisions.length}</span>
                  </div>
                  <ul className="ev-export-decisions">
                    {decisions.map((d: any) => (
                      <li key={d.id}>
                        <span className="ev-export-badge">{d.status}</span>
                        <span>{d.reason}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <section className="ev-export-section">
                <div className="ev-export-section-head">
                  <h3>{uiText("Selected files")}</h3>
                  <span>{preview.files.length} {preview.files.length === 1 ? uiText("file") : uiText("files")} · {size(preview.bytes)}</span>
                </div>
                {preview.files.length > 0 ? (
                  <ul className="ev-export-files">
                    {preview.files.map((f: any) => (
                      <li key={f.resource.id}>
                        <button type="button" className={'ev-export-file' + (selected?.id === f.resource.id && selected?.version === f.resource.version ? ' active' : '')} onClick={() => setSelected(selected?.id === f.resource.id && selected?.version === f.resource.version ? null : f.resource)}>
                          <Icon name="file" size={15} />
                          <code className="ev-export-file-path">{f.provenance?.transform?.fields ? uiText("Table differences") : f.path}</code>
                          <span className="ev-export-file-meta">{size(f.bytes)} · {f.resource.version.slice(0, 12)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="ev-export-empty">{uiText("No files are explicitly linked to this review.")}</p>
                )}
                {selected && (
                  <div className="ev-export-snap">
                    <Snapshot
                      client={client}
                      projectId={projectId}
                      resource={selected}
                    />
                  </div>
                )}
              </section>
              {preview.gaps.length > 0 && (
                <section className="ev-export-section ev-export-gaps">
                  <div className="ev-export-section-head">
                    <h3><Icon name="info" size={14} />{uiText("Evidence gaps")}</h3>
                  </div>
                  <ul>
                    {preview.gaps.map((g: string, i: number) => (
                      <li key={i}>{translateEvidenceGap(g)}</li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
          {result && (
            <div className="ev-export-done" role="status">
              <div className="ev-export-done-copy">
                <Icon name="check" size={15} />
                <div>
                  <strong>{uiText("Evidence package saved")}</strong>
                  <p>{uiText("Saved to")} <code>{result.destination}</code>{uiText(". Open index.html to read it offline.")}</p>
                </div>
              </div>
              <div className="ev-export-done-actions">
                <button type="button" className="small-button" onClick={() => void copyPath()}>
                  <Icon name={copied ? 'check' : 'copy'} size={13} />
                  <span>{copied ? uiText("Copied") : uiText("Copy path")}</span>
                </button>
                <button type="button" className="small-button" onClick={() => void revealProject()}>
                  <Icon name="folder" size={13} />
                  <span>{uiText("Show folder")}</span>
                </button>
              </div>
            </div>
          )}
        </div>
        <footer className="ev-export-foot">
          <button type="button" className="ev-export-refresh" disabled={busy} onClick={() => void inspect()}>
            <Icon name="refresh" size={13} />
            <span>{preview ? uiText("Refresh preview") : uiText("Preview included evidence")}</span>
          </button>
          <div className="ev-export-foot-right">
            <button type="button" onClick={onClose}>{uiText("Close")}</button>
            <button type="button" className="primary" disabled={busy || !preview || !!result} onClick={() => void save()}>
              <Icon name={result ? 'check' : 'download'} size={14} />
              <span>{result ? uiText("Exported") : uiText("Export this selection")}</span>
            </button>
          </div>
        </footer>
      </div>
    </ReviewDialog>
  );
}

function CodeChanges({
  client,
  projectId,
  annotationId,
  cursor
}: {
  client: BrowserClient;
  projectId: string;
  annotationId: string;
  cursor: number;
}) {
  const [files, setFiles] = useState<any[]>([]),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    client.call('evidence.preview', { projectId, annotationId }).then(
      (value) => {
        if (active)
          setFiles(
            (value.files as any[])
              .map((f) => ({
                ...f,
                sourceKind: f.provenance?.observation?.kind ?? 'disk'
              }))
              .filter((f) => /\.(R|r|py|qmd|Rmd|sh|sql)$/.test(f.path))
          );
      },
      (e) => active && setError(e.message)
    );
    return () => {
      active = false;
    };
  }, [annotationId, cursor]);
  const paths = [...new Set(files.map((f) => f.path + ' · ' + f.sourceKind))];
  return (
    <section>
      <h2>{uiText("Code observations")}</h2>
      {error && <p role="alert">{error}</p>}
      {!paths.length && (
        <p>{uiText("No code versions were explicitly retained for this review.")}</p>
      )}
      {paths.map((path) => {
        const versions = files.filter(
          (f) => f.path + ' · ' + f.sourceKind === path
        );
        return (
          <article key={path}>
            <h3>{path}</h3>
            {versions.length > 1 ? (
              <TextComparison
                client={client}
                projectId={projectId}
                before={versions[0].resource}
                after={versions.at(-1).resource}
              />
            ) : (
              <p>
                {uiText("Only one captured version is available. An earlier code version\n                was not retained.")}
              </p>
            )}
          </article>
        );
      })}
    </section>
  );
}
