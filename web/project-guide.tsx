import { useMemo, useState, type ReactNode } from 'react';
import { notesMeaning } from '../src/notes-meaning.js';
import { projectNotesPath } from '../src/project-notes.js';
import { studioViewable } from './canvas.js';
import { Icon } from './icons.js';
import { fileIcon, size, sourceLabels } from './project.js';
import type { ProjectFiles, SourceItem, SourceRow } from './sources.js';

const order: SourceRow[] = ['reports', 'notes', 'results', 'code', 'data', 'workflows', 'references', 'environment'];
function fileRole(item: SourceItem) {
  if (/\.html?$/i.test(item.path)) return 'HTML page';
  if (/\.(qmd|rmd|rnw)$/i.test(item.path)) return 'Report source';
  return item.category === 'figures' ? 'Figure' : item.category === 'data' || item.category === 'results' ? 'Data' :
    item.category === 'code' ? 'Code' : 'Document';
}

// Only project paths seen in the bounded walk can become shortcuts. A citation describes
// what the note mentions, never which version produced the file or whether the claim holds.
export function ProjectGuide({ files, sources, text, onOpen, onPair, preview, actions, expanded = false, compact = false }: {
  files: ProjectFiles; sources: Record<SourceRow, SourceItem[]>; text: string;
  onOpen: (path: string) => void; onPair?: (report: string, source: string) => void; preview: (item: SourceItem) => ReactNode;
  actions?: ReactNode; compact?: boolean; expanded?: boolean;
}) {
  const [choice, choose] = useState<number | null>(null);
  const [open, setOpen] = useState<boolean | null>(null);
  const [query, setQuery] = useState('');
  const parts = useMemo(() => notesMeaning(text).filter(s => s.statements.some(t => t.kind === 'question' || t.kind === 'todo')), [text]);
  const disk = new Set(files.files.map(f => f.path));
  const items = order.flatMap(row => sources[row]).filter(f => disk.has(f.path) && studioViewable(f.path));
  const byPath = new Map(items.map(f => [f.path, f]));
  const topics = disk.has(projectNotesPath) ? parts : [];
  const current = topics.find(s => s.line === choice) ?? topics.at(-1);
  const question = current?.statements.find(t => t.kind === 'question');
  const todos = current?.statements.filter(t => t.kind === 'todo' && !t.done) ?? [];
  const paths = new Set(current?.statements.flatMap(t => t.links));
  const cited = items.filter(f => paths.has(f.path));
  const figure = cited.find(f => /\.(png|jpe?g|svg)$/i.test(f.path));
  const term = query.trim().toLowerCase();
  const matching = items.filter(f => f.path.toLowerCase().includes(term));
  const pairs = new Map<string, string>();
  for (const item of sources.reports) {
    if (!/\.html?$/i.test(item.path) || !byPath.has(item.path)) continue;
    const stem = item.path.replace(/\.html?$/i, '');
    const matching = ['qmd', 'Rmd', 'rmd'].map(ext => stem + '.' + ext).filter(file => byPath.has(file));
    if (matching.length === 1) pairs.set(item.path, matching[0]);
  }
  const comparisons = onPair ? [...pairs].slice(0, 4) : [];
  const paired = new Set(comparisons.flat());
  const rowButton = (item: SourceItem) => <button type="button" className="guide-file" key={item.path} title={item.path} onClick={() => onOpen(item.path)}>
    <Icon name={fileIcon(item)} size={17} /><span>{item.path}</span>
    <small>{fileRole(item)}{item.bytes != null && ' · ' + size(item.bytes)}</small>
  </button>;
  const browse = <div className="guide-index">
    <div className="guide-index-head"><h2>Project documents</h2>
      <div className="search-field"><Icon name="search" size={16} /><input type="search" aria-label="Find a project file" placeholder="Find a file or folder…" value={query} onChange={e => setQuery(e.target.value)} /></div>
    </div>
    {term ? <div aria-live="polite">{matching.slice(0, 16).map(rowButton)}
      <p>{matching.length === 0 ? 'No matching files in this list.' : matching.length > 16 ? 'First 16 matches. Type more to narrow the list.' : ''}</p></div>
      : order.map(row => {
        const section = sources[row].filter(item => byPath.has(item.path) && !paired.has(item.path));
        if (!section.length && !(row === 'reports' && comparisons.length)) return null;
        const limit = row === 'notes' || row === 'reports' ? 5 : 3;
        return <section key={row}><h3>{sourceLabels[row]}</h3>
          {row === 'reports' && onPair && comparisons.map(([report, source]) => <div className="guide-pair" key={report}>
            <div><h3>Matching filenames</h3>{rowButton(byPath.get(report)!)}{rowButton(byPath.get(source)!)}</div>
            <button className="pair-action" onClick={() => onPair(report, source)}><Icon name="layout" size={16} />Open together</button>
          </div>)}{section.slice(0, limit).map(rowButton)}
          {section.length > limit && <details><summary>{section.length - limit} more</summary>{section.slice(limit).map(rowButton)}</details>}</section>;
      })}
    {files.truncated && <p>Partial list. Browse folders to see files outside this index.</p>}
  </div>;
  if (compact && !current) return null;
  const body = <div className="project-guide">
    {current && <div className="guide-reading">
      <nav aria-label="Topics in project notes"><h3>In project notes</h3>
        {topics.map(topic => <button key={topic.line} type="button" aria-pressed={topic === current} onClick={() => choose(topic.line)}>{topic.title}</button>)}
        <button type="button" className="guide-notes" onClick={() => onOpen(projectNotesPath)}><Icon name="document" size={15} />Open notes</button>
      </nav>
      <section key={current.line} aria-live="polite">
        <h2>{question?.text || current.title}</h2>
        {todos.length > 0 && <div className="guide-todos"><h3>Still open in the notes</h3>{todos.map(t => <p key={t.line}>{t.text}</p>)}</div>}
        {cited.length > 0 && <><h3>Files mentioned here</h3>
          <div className="guide-links">{figure && <button className="guide-figure" onClick={() => onOpen(figure.path)} title={figure.path}>{preview(figure)}<span>{figure.path}</span></button>}
            <div>{cited.filter(f => f !== figure).map(rowButton)}</div></div></>}
        {paths.size > cited.length && <p className="muted">{paths.size - cited.length} references unavailable in the current file list.</p>}
      </section>
    </div>}
    {!compact && browse}
    {actions}
  </div>;
  return compact ? <details className="guide-resume" open={open ?? expanded} onToggle={event => setOpen(event.currentTarget.open)}><summary>Topics in project notes · {topics.length}</summary>{body}</details> : body;
}
