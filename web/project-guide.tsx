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
  const index = current ? topics.indexOf(current) : -1;
  const gallery = !current && sources.results.filter(f => byPath.has(f.path) && /\.(png|jpe?g|svg)$/i.test(f.path)).slice(0, 3);
  const rowButton = (item: SourceItem) => <button type="button" className="guide-file" data-icon={fileIcon(item)} key={item.path} title={item.path} onClick={() => onOpen(item.path)}>
    <span className="guide-type"><Icon name={fileIcon(item)} size={16} /></span><span className="guide-path">{item.path}</span>
    <small>{fileRole(item)}{item.bytes != null && ' · ' + size(item.bytes)}</small>
  </button>;
  const browse = <div className="guide-index">
    <div className="guide-index-head"><h2>Project documents</h2>
      <div className="search-field"><Icon name="search" size={16} /><input type="search" aria-label="Find a project file" placeholder="Find a file or folder…" value={query} onChange={e => setQuery(e.target.value)} /></div>
    </div>
    {term ? <div aria-live="polite">{matching.slice(0, 16).map(rowButton)}
      <p>{matching.length === 0 ? 'No matching files in this list.' : matching.length > 16 ? 'First 16 matches. Type more to narrow the list.' : ''}</p></div>
      : <>{gallery && gallery.length > 0 && <section className="guide-gallery"><h3>Figures</h3>
        <div>{gallery.map(item => <button key={item.path} title={item.path} onClick={() => onOpen(item.path)}>
          {preview(item)}<span>{item.name}</span>
        </button>)}</div>
      </section>}
      {order.map(row => {
        const section = sources[row].filter(item => byPath.has(item.path) && !paired.has(item.path) && !(gallery && gallery.includes(item)));
        if (!section.length && !(row === 'reports' && comparisons.length)) return null;
        const limit = row === 'notes' || row === 'reports' ? 5 : 3;
        return <section key={row}><h3>{sourceLabels[row]}</h3>
          {row === 'reports' && onPair && comparisons.map(([report, source]) => <div className="guide-pair" key={report}>
            <div>{rowButton(byPath.get(report)!)}{rowButton(byPath.get(source)!)}</div>
            <button className="pair-action" onClick={() => onPair(report, source)}><Icon name="layout" size={16} />Open together</button>
          </div>)}{section.slice(0, limit).map(rowButton)}
          {section.length > limit && <details><summary>{section.length - limit} more</summary>{section.slice(limit).map(rowButton)}</details>}</section>;
      })}</>}
    {files.truncated && <p>Partial list. Browse folders to see files outside this index.</p>}
  </div>;
  if (compact && !current) return null;
  const body = <div className="project-guide">
    {current && <div className="guide-reading">
      <nav aria-label="Topics in project notes" className="guide-chooser">
        <label className="guide-topic"><Icon name="book" size={16} />
          <select aria-label="Topic in project notes" value={current.line} title={current.title} onChange={e => choose(Number(e.target.value))}>
            {topics.map(topic => <option key={topic.line} value={topic.line}>{topic.title}</option>)}
          </select><Icon name="updown" size={14} />
        </label>
        {topics.length > 1 && <div className="guide-pager">
          <button aria-label="Previous topic" title="Previous topic" disabled={index <= 0} onClick={() => choose(topics[index - 1].line)}><Icon name="back" size={15} /></button>
          <span>{index + 1} / {topics.length}</span>
          <button aria-label="Next topic" title="Next topic" disabled={index + 1 === topics.length} onClick={() => choose(topics[index + 1].line)}><Icon name="chevron" size={15} /></button>
        </div>}
        <button className="guide-notes" onClick={() => onOpen(projectNotesPath)}><Icon name="document" size={15} />Open notes</button>
      </nav>
      <div className="guide-spread" data-files={cited.length > 0 || undefined} key={current.line} aria-live="polite">
        <section>
          <h2>{question?.text || current.title}</h2>
          {todos.length > 0 && <div className="guide-todos"><h3>Unfinished work</h3>
            <ul>{todos.map(t => <li key={t.line}>{t.text}</li>)}</ul>
          </div>}
          {figure && <button className="guide-figure" onClick={() => onOpen(figure.path)} title={figure.path}>
            {preview(figure)}<span><Icon name="image" size={15} />{figure.path}<Icon name="chevron" size={14} /></span>
          </button>}
        </section>
        {cited.length > 0 && <section className="guide-links"><h3>Files in this topic <span>{cited.length}</span></h3>
          {cited.map(rowButton)}
        </section>}
        {paths.size > cited.length && <p className="muted">{paths.size - cited.length} references unavailable in the current file list.</p>}
      </div>
    </div>}
    {!compact && browse}
    {actions}
  </div>;
  return compact ? <details className="guide-resume" open={open ?? expanded} onToggle={event => setOpen(event.currentTarget.open)}><summary>Topics in project notes<span> · {topics.length}</span></summary>{body}</details> : body;
}
