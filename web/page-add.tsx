import type { MouseEvent } from 'react';
import { studioViewable } from './canvas.js';
import { Icon } from './icons.js';
import { fileIcon, sourceLabels } from './project.js';
import type { SourceItem, SourceRow } from './sources.js';

// What a person puts on a Studio page of their own: the Notebook and the views of the sessions it
// runs in (their processes, variables, plots, data flow and servers), the project's Terminal and
// folders, and the project's files by kind, each
// opening in the view it has elsewhere in Studio. A kind lists its first few files; the rest are
// in its own list, which goes on the page too.
export const pageAddLimits = { filesPerKind: 6 };
const rows: SourceRow[] = ['results', 'data', 'code', 'reports', 'workflows', 'notes', 'references', 'environment'];
export function PageAdd({ sources, notebook, sessions = 'unavailable', variables = 'unavailable', plots = 'unavailable', flow = 'unavailable', servers = 'unavailable', console: commands = 'unavailable', files = 'unavailable', onTool, onNotebook, onSessionView, onFile, onAll }: {
  sources: Record<SourceRow, SourceItem[]> | null; notebook: 'absent' | 'present' | 'unavailable';
  sessions?: 'absent' | 'present' | 'unavailable'; variables?: 'absent' | 'present' | 'unavailable'; plots?: 'absent' | 'present' | 'unavailable'; flow?: 'absent' | 'present' | 'unavailable'; servers?: 'absent' | 'present' | 'unavailable';
  // The project's own tools: its Console and its folders.
  console?: 'absent' | 'present' | 'unavailable'; files?: 'absent' | 'present' | 'unavailable'; onTool?: (tool: 'console' | 'files') => void;
  onNotebook: () => void; onSessionView?: (kind: 'sessions' | 'variables' | 'plots' | 'flow' | 'servers') => void; onFile: (path: string) => void; onAll: (row: SourceRow) => void;
}) {
  // A choice made from a menu closes it.
  const chose = (run: () => void) => (event: MouseEvent<HTMLButtonElement>) => { event.currentTarget.closest('details')?.removeAttribute('open'); run(); };
  return <div className="page-add">
    {notebook !== 'unavailable' && <button className="page-add-notebook" onClick={chose(onNotebook)}>
      <Icon name="code" size={17} /><span><strong>{notebook === 'present' ? 'New notebook' : 'Notebook'}</strong><small>{notebook === 'present' ? 'Another notebook, with R and Python sessions of its own' : 'Cells in R and Python sessions of its own'}</small></span>
    </button>}
    {sessions !== 'unavailable' && onSessionView && <button className="page-add-notebook" onClick={chose(() => onSessionView('sessions'))}>
      <Icon name="monitor" size={17} /><span><strong>Sessions</strong><small>{sessions === 'present' ? 'On this page' : 'The R and Python processes: where each runs, its state, Interrupt and Stop'}</small></span>
    </button>}
    {variables !== 'unavailable' && onSessionView && <button className="page-add-notebook" onClick={chose(() => onSessionView('variables'))}>
      <Icon name="list" size={17} /><span><strong>Variables</strong><small>{variables === 'present' ? 'On this page' : 'What the live sessions hold, each value a click away'}</small></span>
    </button>}
    {plots !== 'unavailable' && onSessionView && <button className="page-add-notebook" onClick={chose(() => onSessionView('plots'))}>
      <Icon name="chart" size={17} /><span><strong>Plots</strong><small>{plots === 'present' ? 'On this page' : 'What the live sessions draw, the newest first'}</small></span>
    </button>}
    {flow !== 'unavailable' && onSessionView && <button className="page-add-notebook" onClick={chose(() => onSessionView('flow'))}>
      <Icon name="workflow" size={17} /><span><strong>Data flow</strong><small>{flow === 'present' ? 'On this page' : 'How each value was made: what each cell read and made'}</small></span>
    </button>}
    {servers !== 'unavailable' && onSessionView && <button className="page-add-notebook" onClick={chose(() => onSessionView('servers'))}>
      <Icon name="server" size={17} /><span><strong>Servers</strong><small>{servers === 'present' ? 'On this page' : 'Run R and Python on a server you reach with ssh, and look at its files'}</small></span>
    </button>}
    {commands !== 'unavailable' && onTool && <button className="page-add-notebook" onClick={chose(() => onTool('console'))}>
      <Icon name="prompt" size={17} /><span><strong>{commands === 'present' ? 'New terminal' : 'Terminal'}</strong><small>{commands === 'present' ? 'Another shell in the project folder' : 'Your shell in the project folder, and the commands the Agent ran'}</small></span>
    </button>}
    {files !== 'unavailable' && onTool && <button className="page-add-notebook" onClick={chose(() => onTool('files'))}>
      <Icon name="folder" size={17} /><span><strong>Files</strong><small>{files === 'present' ? 'On this page' : 'The project folders; a file opens beside them'}</small></span>
    </button>}
    {!sources ? <p className="page-add-note" role="status">Reading the project folders…</p>
      : rows.map(row => {
        const items = sources[row].filter(item => studioViewable(item.path));
        if (!items.length) return null;
        return <section key={row} className="page-add-kind" aria-label={sourceLabels[row]}>
          <h3>{sourceLabels[row]}</h3>
          {items.slice(0, pageAddLimits.filesPerKind).map(item => <button key={item.key} title={item.path} onClick={chose(() => onFile(item.path))}><Icon name={fileIcon(item)} size={15} stroke={1.7} /><span>{item.name}</span><small>{item.folder}</small></button>)}
          {items.length > pageAddLimits.filesPerKind && <button className="page-add-all" onClick={chose(() => onAll(row))}>All {items.length} {sourceLabels[row].toLowerCase()}</button>}
        </section>;
      })}
  </div>;
}
