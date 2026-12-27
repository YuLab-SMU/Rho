import { uiText } from './i18n/messages.js';
import { useState, type MouseEvent } from 'react';
import { studioViewable } from './canvas.js';
import { Icon } from './icons.js';
import { fileIcon, sourceLabels } from './project.js';
import type { SourceItem, SourceRow } from './sources.js';

// What a person puts on a Studio page of their own: the Notebook, the project's Files and Terminal,
// secondary runtime inspection views (Sessions, Variables, Plots, Data flow, Servers) tucked under
// a quiet disclosure so the first screen stays uncluttered, and the project's files by kind.
export const pageAddLimits = { filesPerKind: 6 };
const rows: SourceRow[] = ['results', 'data', 'code', 'reports', 'workflows', 'notes', 'references', 'environment'];
export function PageAdd({ sources, notebook, sessions = 'unavailable', variables = 'unavailable', plots = 'unavailable', flow = 'unavailable', servers = 'unavailable', console: commands = 'unavailable', files = 'unavailable', agents = 'unavailable', onTool, onNotebook, onSessionView, onFile, onAll }: {
  sources: Record<SourceRow, SourceItem[]> | null; notebook: 'absent' | 'present' | 'unavailable';
  sessions?: 'absent' | 'present' | 'unavailable'; variables?: 'absent' | 'present' | 'unavailable'; plots?: 'absent' | 'present' | 'unavailable'; flow?: 'absent' | 'present' | 'unavailable'; servers?: 'absent' | 'present' | 'unavailable';
  // The project's own tools: its Console, its folders, and the unified Agent Activity monitor.
  console?: 'absent' | 'present' | 'unavailable'; files?: 'absent' | 'present' | 'unavailable'; agents?: 'absent' | 'present' | 'unavailable'; onTool?: (tool: 'console' | 'files' | 'agents') => void;
  onNotebook: () => void; onSessionView?: (kind: 'sessions' | 'variables' | 'plots' | 'flow' | 'servers') => void; onFile: (path: string) => void; onAll: (row: SourceRow) => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [query, filter] = useState('');
  const term = query.trim().toLowerCase();
  const firstMatch = term && sources
    ? rows.flatMap(row => sources[row].filter(item => studioViewable(item.path) && item.path.toLowerCase().includes(term)))[0]
    : undefined;
  // A choice made from a menu closes it.
  const chose = (run: () => void) => (event: MouseEvent<HTMLButtonElement>) => { event.currentTarget.closest('details')?.removeAttribute('open'); run(); };
  const toolCount = [sessions, variables, plots, flow, servers].filter(state => state !== 'unavailable').length;
  return <div className="page-add">
    {sources && <label className="search-field page-add-search"><Icon name="search" size={16} /><input type="search" aria-label={uiText("Find file in workspace")} value={query} onChange={e => filter(e.target.value)} onKeyDown={e => {
      if (e.key === 'Enter' && firstMatch) {
        e.preventDefault();
        e.currentTarget.closest('details')?.removeAttribute('open');
        onFile(firstMatch.path);
      }
    }} placeholder={uiText("Find a file or folder…")} /></label>}
    {!term && <>
    {notebook !== 'unavailable' && <button className="page-add-notebook" onClick={chose(onNotebook)}>
      <Icon name="code" size={17} /><span><strong>{notebook === 'present' ? uiText("New notebook") : uiText("Notebook")}</strong><small>{notebook === 'present' ? uiText("Another notebook, with R and Python sessions of its own") : uiText("Cells in R and Python sessions of its own")}</small></span>
    </button>}
    {files !== 'unavailable' && onTool && <button className="page-add-notebook" onClick={chose(() => onTool('files'))}>
      <Icon name="folder" size={17} /><span><strong>{uiText("Files")}</strong><small>{files === 'present' ? uiText("On this page") : uiText("Browse project folders and open files in an adjacent pane")}</small></span>
    </button>}
    {commands !== 'unavailable' && onTool && <button className="page-add-notebook" onClick={chose(() => onTool('console'))}>
      <Icon name="prompt" size={17} /><span><strong>{commands === 'present' ? uiText("New terminal") : uiText("Terminal")}</strong><small>{commands === 'present' ? uiText("Another shell in the project folder") : uiText("Your shell in the project folder, and the commands the Agent ran")}</small></span>
    </button>}
    {agents !== 'unavailable' && onTool && <button className="page-add-notebook" onClick={chose(() => onTool('agents'))}>
      <Icon name="spark" size={17} /><span><strong>{uiText("Agent Activity")}</strong><small>{agents === 'present' ? uiText("On this page") : uiText("Monitor all Agents, parallel sessions, and live activity in one window")}</small></span>
    </button>}
    {toolCount > 0 && onSessionView && <div className="page-add-more">
      <button type="button" className="page-add-more-toggle" aria-expanded={moreOpen} onClick={event => {
        // This expands the picker. Only a choice should reach the enclosing menu's close handler.
        event.stopPropagation();
        setMoreOpen(open => !open);
      }}>
        <Icon name="chevron" size={13} stroke={2} />
        <span>{uiText("More tools")}</span>
        <small>{toolCount}</small>
      </button>
      {moreOpen && <div className="page-add-more-group">
        {sessions !== 'unavailable' && <button className="page-add-notebook" onClick={chose(() => onSessionView('sessions'))}>
          <Icon name="monitor" size={17} /><span><strong>{uiText("Sessions")}</strong><small>{sessions === 'present' ? uiText("On this page") : uiText("Monitor, interrupt, or stop local and remote R and Python sessions")}</small></span>
        </button>}
        {variables !== 'unavailable' && <button className="page-add-notebook" onClick={chose(() => onSessionView('variables'))}>
          <Icon name="list" size={17} /><span><strong>{uiText("Variables")}</strong><small>{variables === 'present' ? uiText("On this page") : uiText("What the live sessions hold, each value a click away")}</small></span>
        </button>}
        {plots !== 'unavailable' && <button className="page-add-notebook" onClick={chose(() => onSessionView('plots'))}>
          <Icon name="chart" size={17} /><span><strong>{uiText("Plots")}</strong><small>{plots === 'present' ? uiText("On this page") : uiText("What the live sessions draw, the newest first")}</small></span>
        </button>}
        {flow !== 'unavailable' && <button className="page-add-notebook" onClick={chose(() => onSessionView('flow'))}>
          <Icon name="workflow" size={17} /><span><strong>{uiText("Data flow")}</strong><small>{flow === 'present' ? uiText("On this page") : uiText("Trace the inputs and outputs of each notebook cell")}</small></span>
        </button>}
        {servers !== 'unavailable' && <button className="page-add-notebook" onClick={chose(() => onSessionView('servers'))}>
          <Icon name="server" size={17} /><span><strong>{uiText("Servers")}</strong><small>{servers === 'present' ? uiText("On this page") : uiText("Run R and Python on a server you reach with ssh, and look at its files")}</small></span>
        </button>}
      </div>}
    </div>}
    </>}
    {term && sources && !rows.some(row => sources[row].some(item => studioViewable(item.path) && item.path.toLowerCase().includes(term))) && <p className="page-add-note" role="status">{uiText("No matches in the listed files.")}</p>}
    {!sources ? <p className="page-add-note" role="status">{uiText("Reading the project folders…")}</p>
      : rows.map(row => {
        const items = sources[row].filter(item => studioViewable(item.path) && item.path.toLowerCase().includes(term));
        if (!items.length) return null;
        return <section key={row} className="page-add-kind" aria-label={sourceLabels[row]}>
          <h3>{sourceLabels[row]}</h3>
          {items.slice(0, pageAddLimits.filesPerKind).map(item => <button key={item.key} title={item.path} onClick={chose(() => onFile(item.path))}><Icon name={fileIcon(item)} size={15} stroke={1.7} /><span>{item.name}</span><small>{item.folder}</small></button>)}
          {items.length > pageAddLimits.filesPerKind && <button className="page-add-all" onClick={chose(() => onAll(row))}>{uiText("All")} {items.length} {sourceLabels[row].toLowerCase()}</button>}
        </section>;
      })}
  </div>;
}
