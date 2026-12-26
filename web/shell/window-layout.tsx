import { uiText } from '../i18n/messages.js';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CompositionSummary, WorkspaceSnapshot } from '../../src/browser.js';
import { fileStacks } from '../../src/shell-layout.js';
import { boundResource } from '../executions.js';
import { projectPath } from '../explore.js';
import { StackPicker } from '../file-stack.js';
import { useFlowRows, type Flow, type FlowRow } from '../studio-flow.js';
import { studioViewId, type Process } from '../process-context.js';
import { title } from './owner.js';
import { TimeOrder } from '../studio-time.js';
import { useRegisterStudioToolbar, type StudioToolbarState } from '../studio-toolbar.js';

// No layout writes. Views stay with their pane, their owner and their
// window. Only the list of visible tabs and the slots they occupy change.
export function useWindowLayout(
  layout: CompositionSummary,
  snapshot: WorkspaceSnapshot,
  order: string[],
  focused: string,
  select: (id: string) => void,
  process: Process | null,
  primary: boolean,
) {
  const [time, setTime] = useState(false);
  const [newest, setNewest] = useState(false);
  const openInStudio = (id: string) => { select(id); setTime(false); };
  const manual = primary && !process;
  const byTime = manual && time && !!order.length;
  const views = useMemo(() => new Map(layout.views.map(v => [v.id, v])), [layout.views]);
  const paths = useMemo(() => {
    if (process) return new Map(process.files.map(f => [studioViewId(f.path), f.role + '/' + f.path]));
    const result = new Map<string, string>();
    for (const view of views.values()) {
      const resource = boundResource(view, snapshot.resources);
      const doc = (view.bindings as { document?: { documentId?: string } })?.document?.documentId;
      const path = doc ? snapshot.documents.find(d => d.id === doc)?.path : resource?.path && projectPath(resource);
      if (path) result.set(view.id, path);
    }
    return result;
  }, [process?.files, views, snapshot.documents, snapshot.resources]);

  // Ordinary layouts have no historical open timestamps. Start in saved
  // order and append newly observed ids. A drag doesn't rewrite this order.
  const previous = useRef<string[]>([]);
  const sequence = useMemo(() => {
    const current = new Set(manual ? order : []);
    const kept = previous.current.filter(id => current.delete(id));
    return [...kept, ...current];
  }, [manual, order]);
  useLayoutEffect(() => { previous.current = sequence; }, [sequence]);
  const rows = useMemo((): FlowRow[] => fileStacks(sequence, id => paths.get(id)).map(({ items, suffix }, index) => ({
    key: items[0], first: index, position: index + 1, suffix,
    files: items.map(viewId => ({
      viewId, path: paths.get(viewId) ?? '', title: title(views.get(viewId)!), first: index,
      role: 'result', category: null, lead: false, versions: [],
    })),
  })), [sequence, paths, views]);
  const jump = useMemo(() => manual && focused ? { id: focused } : undefined, [manual, focused]);
  const windows = useFlowRows(rows, jump);
  const flow: Flow | undefined = process?.flow ?? (byTime ? {
    ...windows, newest, openInStudio, messages: [], activity: { cell: [], command: [] }, working: false,
    opening: () => false, following: false, available: new Set(order),
    status: () => '', pick: select, pause: () => {},
  } : undefined);

  const toolbarState: StudioToolbarState | null = manual
    ? {
        mode: byTime ? 'time' : 'split',
        canSwitchLayout: order.length > 1,
        onChangeMode: next => setTime(next === 'time'),
        timelineOrder: byTime ? { newest, toggle: () => setNewest(v => !v) } : undefined,
        windowGroups: order.length > 1
          ? [{
              label: uiText("This workspace"),
              items: order.map(id => ({ id, label: title(views.get(id)!), open: () => openInStudio(id) })),
            }]
          : [],
      }
    : null;
  useRegisterStudioToolbar(toolbarState);

  // Restrict folding to siblings in the same pane. A deliberate split
  // (for example, comparing two CSVs) always shows both sides.
  const fronts = new Set(windows.rows.map(row => row.id));
  const tabGroup = (ids: string[], active: string) => {
    const stacks = new Map<string, string[]>();
    const tabs = fileStacks(ids, id => paths.get(id)).map(({ items }) => {
      const front = items.includes(active) ? active : items.find(id => fronts.has(id)) ?? items[0];
      if (items.length > 1) stacks.set(front, items);
      return front;
    });
    const picker = (id: string) => {
      const family = process?.stacks?.get(id);
      if (process && family) return <StackPicker compact suffix={family[0].path.split('.').at(-1)!} value={family.find(f => studioViewId(f.path) === id)?.path}
        pick={process.showPath} files={family.map(f => ({ id: f.path, label: f.title }))}/>;
      const items = stacks.get(id);
      return items && <StackPicker compact suffix={paths.get(id)!.split('.').at(-1)!} value={id} pick={select}
        files={items.map(key => ({ id: key, label: title(views.get(key)!) }))}/>;
    };
    return { tabs, picker };
  };
  // In Panels mode the workspace shows its pane tabs directly with zero extra chrome.
  // In Timeline mode, keep a minimal one-line order strip so the user can reverse order at a glance.
  const toolbar = byTime ? (
    <div className="studio-time-bar">
      <TimeOrder newest={newest} toggle={() => setNewest(v => !v)} />
    </div>
  ) : null;
  return { flow, tabGroup, toolbar };
}
