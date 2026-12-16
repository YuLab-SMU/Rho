import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { BrowserClient, ProjectRuns, TaskMapResponse, WorkspaceSnapshot } from '../src/browser.js';
import { computeNotesAppendEdit, projectNotesPath, notesSections } from '../src/project-notes.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { Icon } from './icons.js';
import './research-workbench.css';

type ProjectWork = RhoOutput<'project.work.read'>;
type RunExport = RhoOutput<'action.export'>;
type Tab = 'overview' | 'ideas' | 'work' | 'results';
type Idea = { title: string; question: string; detail: string };

const tabs: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'ideas', label: 'Ideas' },
  { id: 'work', label: 'Work' },
  { id: 'results', label: 'Results' },
];

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The project record could not be read.';
}

function stateLabel(value: string) {
  return value.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

function exportStatus(result: RunExport, execution: string) {
  if (!result.partial) return `Exported to ${result.destination}`;
  const omitted = result.files.filter(file => file.role === 'output' && file.state !== 'exported').length;
  const details = [
    omitted ? `${omitted} declared output${omitted === 1 ? '' : 's'} not included` : '',
    execution !== 'completed' ? `execution ${stateLabel(execution)}` : '',
  ].filter(Boolean);
  return `Partial export (${details.join('; ') || 'see provenance report'}) to ${result.destination}`;
}

function ideaRecords(text: string): Idea[] {
  const lines = text.split('\n');
  return notesSections(text).filter(section => /^idea:/i.test(section.title)).map(section => {
    let inQuestion = false;
    const question: string[] = [], detail: string[] = [];
    for (let i = section.line + 1; i < lines.length && !/^##\s/.test(lines[i]!); i++) {
      const line = lines[i]!.trim();
      if (/^<!--\s*rho:session\s/.test(line)) continue;
      if (/^###\s+question\s*$/i.test(line)) { inQuestion = true; continue; }
      if (/^###\s/.test(line)) { inQuestion = false; continue; }
      if (!line) continue;
      (inQuestion ? question : detail).push(line);
    }
    return { title: section.title.replace(/^idea:\s*/i, ''), question: question.join(' ').trim(), detail: detail.join(' ').trim() };
  });
}

function EvidenceBadge({ label, value }: { label: string; value: string | number }) {
  return <span className="research-evidence-badge"><span>{label}</span><strong>{value}</strong></span>;
}

export function ResearchWorkbench({ client, snapshot, notesText, onGraph, onReview, onOpenFile, onOpenNotes, onNewConversation }: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  notesText: string;
  onGraph: () => void;
  onReview?: () => void;
  onOpenFile?: (path: string) => void;
  onOpenNotes?: () => void;
  onNewConversation: () => void;
}) {
  const projectId = snapshot.project.id;
  const has = (method: string) => snapshot.catalog.operations.some(operation => operation.method === method && operation.state === 'available' && operation.authorized);
  const canReadTaskMap = has('task.map.read');
  const canReadRuns = has('project.runs');
  const canReadWork = has('project.work.read');
  const canOpenFile = has('project.openFile');
  const [tab, setTab] = useState<Tab>('overview');
  const [taskMap, setTaskMap] = useState<TaskMapResponse | null>(null);
  const [runs, setRuns] = useState<ProjectRuns | null>(null);
  const [work, setWork] = useState<ProjectWork | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [ideaTitle, setIdeaTitle] = useState('');
  const [ideaQuestion, setIdeaQuestion] = useState('');
  const [ideaMethod, setIdeaMethod] = useState('');
  const [ideaBusy, setIdeaBusy] = useState(false);
  const [ideaMessage, setIdeaMessage] = useState('');
  const [localIdeas, setLocalIdeas] = useState<Idea[]>([]);
  const [runExports, setRunExports] = useState<Record<string, RunExport>>({});
  const [exportingRun, setExportingRun] = useState<string | null>(null);
  const [exportError, setExportError] = useState('');
  const ideas = useMemo(() => {
    const stored = ideaRecords(notesText);
    const known = new Set(stored.map(idea => `${idea.title}\n${idea.question}`));
    return [...stored, ...localIdeas.filter(idea => !known.has(`${idea.title}\n${idea.question}`))];
  }, [notesText, localIdeas]);
  const canAddIdea = ['document.open', 'document.read', 'document.edit', 'document.save'].every(has);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setErrors({});
    const read = async <T,>(method: string, request: Promise<T> | null): Promise<T | null> => {
      if (!request) return null;
      try { return await request; }
      catch (error) {
        if (live) setErrors(current => ({ ...current, [method]: errorMessage(error) }));
        return null;
      }
    };
    const taskRequest = canReadTaskMap ? client.call('task.map.read', { projectId }) : null;
    const runsRequest = canReadRuns ? client.call('project.runs', { projectId, limit: 12 }) : null;
    const workRequest = canReadWork ? client.call('project.work.read', { projectId, limit: 8 }) : null;
    void Promise.all([
      read('task.map.read', taskRequest),
      read('project.runs', runsRequest),
      read('project.work.read', workRequest),
    ]).then(([nextMap, nextRuns, nextWork]) => {
      if (!live) return;
      setTaskMap(nextMap);
      setRuns(nextRuns);
      setWork(nextWork);
      setLoading(false);
    });
    return () => { live = false; };
  }, [client, projectId, refreshKey, canReadTaskMap, canReadRuns, canReadWork]);

  async function addIdea(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = ideaTitle.trim().replace(/[\r\n]+/g, ' '), question = ideaQuestion.trim(), method = ideaMethod.trim();
    if (!canAddIdea || !title || !question || ideaBusy) return;
    setIdeaBusy(true);
    setIdeaMessage('');
    const ideaId = `research-idea-${crypto.randomUUID()}`;
    const changeId = `research-idea-${crypto.randomUUID()}`;
    try {
      const opened = await client.call('document.open', { projectId, path: projectNotesPath });
      const current = await client.call('document.read', { projectId, documentId: opened.id });
      const rendered = [
        `## Idea: ${title}`,
        '',
        '### Question',
        question,
        ...(method ? ['', '### Data & method', method] : []),
      ].join('\n') + '\n';
      const patch = computeNotesAppendEdit(current.content, rendered);
      const edited = await client.call('document.edit', {
        projectId,
        documentId: current.id,
        expectedVersion: current.version,
        expectedRevision: current.revision,
        changeId,
        undoGroup: ideaId,
        edits: [{ from: patch.from, to: patch.to, insert: patch.insert }],
      });
      if (!current.dirty) {
        await client.call('document.save', {
          projectId,
          documentId: edited.id,
          expectedVersion: edited.version,
          expectedRevision: edited.revision,
          expectedDiskDigest: edited.diskDigest,
          changeId: `${changeId}:save`,
        });
        setIdeaMessage('Idea saved in the shared project notes.');
      } else {
        setIdeaMessage('Idea added to the shared notes buffer. Existing unsaved edits are preserved.');
      }
      setLocalIdeas(currentIdeas => [...currentIdeas, { title, question, detail: method }]);
      setIdeaTitle('');
      setIdeaQuestion('');
      setIdeaMethod('');
    } catch (error) {
      setIdeaMessage(errorMessage(error));
    } finally {
      setIdeaBusy(false);
    }
  }

  async function exportRun(operationId: string) {
    if (!has('action.export') || exportingRun) return;
    setExportingRun(operationId);
    setExportError('');
    try {
      const destination = `exports/research/${crypto.randomUUID()}`;
      const result = await client.call('action.export', { projectId, operationId, destination, unsaved: 'leave' });
      setRunExports(current => ({ ...current, [operationId]: result }));
    } catch (error) {
      setExportError(errorMessage(error));
    } finally {
      setExportingRun(null);
    }
  }

  const availableRuns = runs?.runs ?? [];
  const integrityVerifiedRuns = availableRuns.filter(run => run.integrity === 'verified').length;
  const openReviews = snapshot.annotations.filter(annotation => annotation.status !== 'resolved').length;
  const activeSessions = work?.sessions.filter(session => session.state === 'running' || session.state === 'waiting') ?? [];
  const selectedTab = tabs.find(item => item.id === tab)!;

  return <section className="research-page" aria-labelledby="research-title">
    <header className="research-heading">
      <div><p className="research-project-name">{snapshot.project.name}</p><h1 id="research-title">Research</h1></div>
      <div className="research-heading-actions">
        <button type="button" onClick={() => setRefreshKey(value => value + 1)} disabled={loading}>Refresh</button>
        {has('conversation.start') && <button type="button" className="primary" onClick={onNewConversation}><Icon name="prompt" size={15} />New conversation</button>}
      </div>
    </header>

    <div className="research-tabs" role="tablist" aria-label="Research views">
      {tabs.map(item => <button key={item.id} type="button" role="tab" id={`research-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="research-panel" onClick={() => setTab(item.id)}>{item.label}{item.id === 'ideas' && ideas.length > 0 ? <span>{ideas.length}</span> : null}</button>)}
    </div>

    <section id="research-panel" className="research-panel" role="tabpanel" aria-labelledby={`research-tab-${tab}`}>
      {loading && <p className="research-state" role="status">Reading project work…</p>}
      {!loading && Object.entries(errors).map(([method, message]) => <p className="research-error" key={method} role="status">{stateLabel(method)}: {message}</p>)}

      {tab === 'overview' && <>
        <section className="research-question">
          <div className="research-section-heading"><div><h2>Research question</h2><span>{taskMap ? 'From the project task map' : errors['task.map.read'] ? 'Task map could not be read' : canReadTaskMap ? 'No question recorded yet' : 'Task-map access is unavailable'}</span></div><button type="button" onClick={onGraph}><Icon name="graph" size={15} />Open Graph</button></div>
          <p>{taskMap?.question || (errors['task.map.read'] ? 'The task map could not be read.' : canReadTaskMap ? 'Start a conversation with the Agent to record the study question and organize the work.' : 'Open this project with a session that can read its task map.')}</p>
        </section>
        <div className="research-metrics" aria-label="Project research status">
          <div><strong>{taskMap?.items.length ?? '—'}</strong><span>Work items</span></div>
          <div><strong>{availableRuns.length || 0}</strong><span>Recent runs</span></div>
          <div><strong>{integrityVerifiedRuns}</strong><span>Integrity verified</span></div>
          <div><strong>{openReviews}</strong><span>Open reviews</span></div>
        </div>
        <div className="research-overview-columns">
          <section><div className="research-section-heading"><h2>Current work</h2><button type="button" onClick={() => setTab('work')}>All work</button></div>
            {!canReadTaskMap ? <p className="research-empty">Task-map data is unavailable to this project session.</p> : errors['task.map.read'] ? null : !taskMap?.items.length ? <p className="research-empty">Work items appear here when the Agent declares them in the Rho task map.</p>
              : <ul className="research-list">{taskMap.items.slice(0, 5).map(item => <li key={item.id}><div><strong>{item.title}</strong><span>{item.summary || item.kind}</span></div><span className="research-state-tag">{taskMap.vocabulary.states[item.state]?.label ?? stateLabel(item.state)}</span></li>)}</ul>}
          </section>
          <section><div className="research-section-heading"><h2>Recent evidence</h2><button type="button" onClick={() => setTab('results')}>All results</button></div>
            {!canReadRuns ? <p className="research-empty">Run records are unavailable to this project session.</p> : errors['project.runs'] ? null : !availableRuns.length ? <p className="research-empty">Analysis run records will appear here when project work is submitted through Rho.</p>
              : <ul className="research-list">{availableRuns.slice(0, 5).map(run => <li key={run.operationId}><div><strong>{run.script || run.action}</strong><span>{stateLabel(run.execution)} · {stateLabel(run.integrity)}</span></div><time dateTime={run.acceptedAt}>{new Date(run.acceptedAt).toLocaleDateString()}</time></li>)}</ul>}
          </section>
        </div>
        <section className="research-active"><div className="research-section-heading"><h2>Active sessions</h2><span>{activeSessions.length}</span></div>
          {!canReadWork ? <p className="research-empty">Session activity is unavailable to this project session.</p> : errors['project.work.read'] ? null : !activeSessions.length ? <p className="research-empty">No active Agent sessions recorded for this project.</p> : <ul className="research-session-list">{activeSessions.slice(0, 6).map(session => <li key={session.id}><Icon name="chat" size={15} /><strong>{session.title}</strong><span>{session.agent} · {stateLabel(session.state)}</span></li>)}</ul>}
        </section>
      </>}

      {tab === 'ideas' && <>
        <div className="research-section-heading"><div><h2>Research ideas</h2><span>Stored in the shared project notes</span></div>{onOpenNotes && <button type="button" onClick={onOpenNotes}><Icon name="sticky" size={15} />Open Notes</button>}</div>
        {canAddIdea && <form className="research-idea-form" onSubmit={event => void addIdea(event)}>
          <label>Title<input value={ideaTitle} onChange={event => setIdeaTitle(event.target.value)} maxLength={80} required /></label>
          <label>Question or hypothesis<textarea value={ideaQuestion} onChange={event => setIdeaQuestion(event.target.value)} maxLength={4000} rows={3} required /></label>
          <label>Data or method<textarea value={ideaMethod} onChange={event => setIdeaMethod(event.target.value)} maxLength={4000} rows={2} /></label>
          <div className="research-form-actions"><button type="submit" className="primary" disabled={ideaBusy || !ideaTitle.trim() || !ideaQuestion.trim()}>{ideaBusy ? 'Saving…' : 'Add idea'}</button>{ideaMessage && <p role="status">{ideaMessage}</p>}</div>
        </form>}
        {!canAddIdea && <p className="research-empty">This project session cannot edit shared notes.</p>}
        {!ideas.length ? <p className="research-empty">No research ideas have been recorded in this project yet.</p>
          : <ul className="research-idea-list">{ideas.map((idea, index) => <li key={`${idea.title}:${index}`}><h3>{idea.title}</h3>{idea.question && <p>{idea.question}</p>}{idea.detail && <span>{idea.detail}</span>}</li>)}</ul>}
      </>}

      {tab === 'work' && <>
        <div className="research-section-heading"><div><h2>Work map</h2><span>{taskMap?.question || 'Rho task map and project activity'}</span></div><button type="button" onClick={onGraph}><Icon name="graph" size={15} />Open Graph</button></div>
        {!canReadTaskMap ? <p className="research-empty">Task-map data is unavailable to this project session.</p> : errors['task.map.read'] ? null : !taskMap?.items.length ? <p className="research-empty">The Agent can declare modules and tasks in the Rho task map. They will be shared with the Graph and project conversations.</p>
          : <ul className="research-work-list">{taskMap.items.map(item => <li key={item.id}><span className="research-work-kind">{taskMap.vocabulary.kinds[item.kind]?.label ?? stateLabel(item.kind)}</span><div><h3>{item.title}</h3>{item.summary && <p>{item.summary}</p>}{item.lines?.length ? <ul>{item.lines.slice(0, 3).map((line, index) => <li key={`${item.id}:${index}`}>{line.text}</li>)}</ul> : null}</div><span className="research-state-tag">{taskMap.vocabulary.states[item.state]?.label ?? stateLabel(item.state)}</span></li>)}</ul>}
        <section className="research-session-section"><div className="research-section-heading"><h2>Session activity</h2>{work && <EvidenceBadge label="Retained sessions" value={work.sessions.length} />}</div>
          {!canReadWork ? <p className="research-empty">Session activity is unavailable to this project session.</p> : errors['project.work.read'] ? null : !work?.sessions.length ? <p className="research-empty">No session activity is recorded.</p> : <ul className="research-list">{work.sessions.slice(0, 12).map(session => <li key={session.id}><div><strong>{session.title}</strong><span>{session.agent} · {stateLabel(session.state)}</span></div><time>{session.state}</time></li>)}</ul>}
        </section>
      </>}

      {tab === 'results' && <>
        <div className="research-section-heading"><div><h2>Results and evidence</h2><span>Execution, artifact integrity, and domain checks remain separate records</span></div><div className="research-heading-actions">{openReviews > 0 && onReview && <button type="button" onClick={onReview}>Open reviews ({openReviews})</button>}<EvidenceBadge label="Integrity verified" value={integrityVerifiedRuns} /></div></div>
        {!canReadRuns ? <p className="research-empty">Run records are unavailable to this project session.</p> : errors['project.runs'] ? null : !availableRuns.length ? <p className="research-empty">No analysis runs are recorded for this project.</p>
          : <ul className="research-run-list">{availableRuns.map(run => <li key={run.operationId}>
            <div className="research-run-title"><strong>{run.script || run.action}</strong><time dateTime={run.acceptedAt}>{new Date(run.acceptedAt).toLocaleString()}</time></div>
            <div className="research-run-facts"><EvidenceBadge label="Execution" value={stateLabel(run.execution)} /><EvidenceBadge label="Integrity" value={stateLabel(run.integrity)} /><EvidenceBadge label="Domain" value={stateLabel(run.domain)} /><EvidenceBadge label="Completion" value={stateLabel(run.completion)} /></div>
            {!!run.declared.length && <div className="research-run-files" aria-label="Declared result files">{run.declared.map(file => <span key={file.path}>{file.path} · {file.present ? 'present' : 'missing'}</span>)}</div>}
            {has('action.export') && <div className="research-run-export">
              {runExports[run.operationId]
                ? <>
                  <span role="status">{exportStatus(runExports[run.operationId]!, run.execution)}</span>
                  {runExports[run.operationId]!.files.filter(file => file.role === 'output' && file.state !== 'exported').map(file => <span key={`${file.path}:${file.state}`} title={file.reason}>{file.path} · {stateLabel(file.state)}</span>)}
                  {runExports[run.operationId]!.files.filter(file => file.state === 'exported' && file.file).map(file => <button key={file.file} type="button" disabled={!canOpenFile || !onOpenFile} onClick={() => onOpenFile?.(`${runExports[run.operationId]!.destination}/${file.file}`)}>{file.file}</button>)}
                  <button type="button" disabled={!canOpenFile || !onOpenFile} onClick={() => onOpenFile?.(`${runExports[run.operationId]!.destination}/PROVENANCE.md`)}>PROVENANCE.md</button>
                </>
                : <button type="button" disabled={exportingRun !== null} onClick={() => void exportRun(run.operationId)}>{exportingRun === run.operationId ? 'Exporting…' : 'Export run files'}</button>}
            </div>}
          </li>)}</ul>}
        {exportError && <p className="research-error" role="status">Run export: {exportError}</p>}
        {runs?.truncated && <p className="research-empty">Showing the 12 most recent runs.</p>}
      </>}
    </section>
    <footer className="research-footer"><span>{selectedTab.label} · {snapshot.project.name}</span><span>{loading ? 'Updating' : 'Rho project records'}</span></footer>
  </section>;
}
