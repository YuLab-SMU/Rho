import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { TextComparison } from '@rho-workspace/plugin-documents/ui';
import { useEffect, useState } from 'react';
import { ReviewPanel } from '@rho-workspace/plugin-annotations/ui';
import { TableComparison } from '@rho-workspace/plugin-tables/ui';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { AgentMarkdown } from './markdown.js';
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
    [busy, setBusy] = useState(false);
  async function inspect() {
    setBusy(true);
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
  async function save() {
    setBusy(true);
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
  return (
    <ReviewDialog label={uiText("Export evidence")} onClose={onClose}>
      <button onClick={onClose}>{uiText("Close export")}</button>
      <h2>{uiText("Export read-only evidence")}</h2>
      <p>
        {uiText("Only this question, its replies, decisions and explicitly linked\n        captured files are included. Completeness of the analysis evidence is not established.")}
      </p>
      {error && <p role="alert">{error}</p>}
      <button disabled={busy} onClick={() => void inspect()}>
        {uiText("Preview included evidence")}
      </button>
      {preview && (
        <>
          <h3>{uiText("Question and replies")}</h3>
          {preview.thread.messages.map((m: any) => (
            <div key={m.id}>
              <AgentMarkdown text={m.draft.text} streaming={false} />
            </div>
          ))}
          <h3>{uiText("Human decisions")}</h3>
          {(preview.thread.decisions ?? []).map((d: any) => (
            <p key={d.id}>
              {d.status} · {d.reason}
            </p>
          ))}
          <h3>{uiText("Selected files")}</h3>
          <p>
            {preview.files.length} {uiText("files ·")} {preview.bytes} {uiText("bytes")}
          </p>
          <ul>
            {preview.files.map((f: any) => (
              <li key={f.resource.id}>
                <button onClick={() => setSelected(f.resource)}>
                  {f.provenance?.transform?.fields
                    ? uiText("Table differences")
                    : f.path}
                </button>{' '}
                · {f.bytes} {uiText("bytes ·")} {f.resource.version.slice(0, 12)}
              </li>
            ))}
          </ul>
          {selected && (
            <Snapshot
              client={client}
              projectId={projectId}
              resource={selected}
            />
          )}
          <h3>{uiText("Evidence gaps")}</h3>
          <ul>
            {preview.gaps.map((g: string, i: number) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
          <button disabled={busy || !!result} onClick={() => void save()}>
            {uiText("Export this selection")}
          </button>
        </>
      )}
      {result && (
        <p role="status">
          {uiText("Saved to")} {result.destination}{uiText(". Open index.html to read it offline.")}
        </p>
      )}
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
