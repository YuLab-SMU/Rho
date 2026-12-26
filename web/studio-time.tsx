import { uiText } from './i18n/messages.js';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { clock } from './timeline-kinds.js';
import { Icon } from './icons.js';
import './studio-time.css';

export type WindowGroup = { label: string; views: { id: string; label: string }[]; open: (id: string) => void };

// Keep native typeahead, the mobile picker and arbitrary Unicode view names.
// Use a group index since two workspaces can have identical view ids.
export function WindowPicker({ groups }: { groups: WindowGroup[] }) {
  if (!groups.some(group => group.views.length)) return null;
  return <label className="studio-window-picker" title={uiText("Open a window in Studio")}>
    <Icon name="layout" size={14}/><span>{uiText("Windows")}</span><Icon name="chevron" size={11}/>
    <select aria-label={uiText("Open a window in Studio")} value="" onChange={event => {
      const value = event.currentTarget.value, split = value.indexOf(':');
      if (split > 0) groups[Number(value.slice(0, split))]?.open(value.slice(split + 1));
    }}>
      <option value="" disabled>{uiText("Open in Studio")}</option>
      {groups.map((group, i) => group.views.length > 0 && <optgroup key={i} label={group.label}>
        {group.views.map(view => <option key={view.id} value={i + ':' + view.id}>{view.label}</option>)}
      </optgroup>)}
    </select>
  </label>;
}

export function TimeOrder({ newest, toggle }: { newest: boolean; toggle: () => void }) {
  return <button type="button" className="studio-time-order" title={newest ? uiText("Show oldest first") : uiText("Show newest first")}
    onClick={toggle}><Icon name={newest ? 'arrow-up' : 'arrow-down'} size={14}/>{newest ? uiText("Newest first") : uiText("Oldest first")}</button>;
}

// Endpoints are event seconds, not percentages. Choosing a past end stays put
// while the Agent works. Leaving the right handle at the edge follows new data.
export function useTimeWindow(times: number[], pause: () => void) {
  const [newest, setNewest] = useState(false);
  const [bounds, setBounds] = useState<{ start?: number; end?: number }>({});
  const points = useMemo(() => [...new Set(times.filter(Number.isFinite).map(ms => Math.floor(ms / 1000) * 1000))]
    .sort((a, b) => a - b), [times]);
  const last = points.length - 1;
  const start = Math.min(last, points.findLastIndex(ms => ms < (bounds.start ?? -Infinity)) + 1);
  const end = Math.max(start, points.findLastIndex(ms => ms <= (bounds.end ?? Infinity)));
  const change = (edge: 'start' | 'end', index: number) => {
    pause();
    const left = edge === 'start' ? Math.min(index, end) : start;
    const right = edge === 'end' ? Math.max(index, start) : end;
    setBounds({ start: left ? points[left] : undefined, end: right === last ? undefined : points[right] });
  };
  const reset = () => setBounds({});
  const from = start > 0 ? points[start] : -Infinity;
  const to = end < last ? points[end] + 999 : Infinity;
  return { newest, from, to, points, start, end, change, reset, toggle: () => { pause(); setNewest(!newest); } };
}

export function TimeControls({ time, earlier, children }: { time: ReturnType<typeof useTimeWindow>; earlier?: ReactNode; children?: ReactNode }) {
  const { newest, toggle, start, end, points, change } = time;
  const last = points.length - 1, hint = useId();
  if (last < 1) return children || earlier ? <div className="studio-time-bar">{earlier}{children}</div> : null;
  const dated = new Date(points[0]).toDateString() !== new Date(points[last]).toDateString();
  const label = (index: number) => (dated ? new Date(points[index]).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' : '') + clock(points[index], true);
  const reset = start > 0 || end < last;
  return <div className="studio-time-bar" role="group" aria-label={uiText("Timeline controls")}>
    {earlier}
    <TimeOrder newest={newest} toggle={toggle}/>
    <div className="studio-time-span" role="group" aria-label={uiText("Time range")}>
      <time title={new Date(points[start]).toLocaleString()}>{label(start)}</time>
      <div className="studio-range" onPointerDown={event => {
        if (event.target instanceof HTMLInputElement || event.button !== 0) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const i = Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left - 14) / (rect.width - 28))) * last);
        change(i <= (start + end) / 2 ? 'start' : 'end', i);
      }}>
        <div className="studio-range-track"><span style={{ left: `calc((100% - 14px) * ${start / last})`,
          right: `calc((100% - 14px) * ${1 - end / last})` }}/></div>
        {(['start', 'end'] as const).map(edge => {
          const value = edge === 'start' ? start : end;
          return <input key={edge} type="range" min={0} max={last} value={value} aria-label={(uiText("Range") + " ") + edge}
            aria-describedby={hint} aria-valuetext={new Date(points[value]).toLocaleString()}
            onChange={e => change(edge, e.currentTarget.valueAsNumber)} />;
        })}
      </div>
      <time title={new Date(points[end]).toLocaleString()}>{label(end)}</time>
      <button type="button" className="icon-button" aria-label={uiText("Reset time range")} title={uiText("Reset time range")} disabled={!reset} onClick={time.reset}><Icon name="restore" size={14}/></button>
      <span id={hint} hidden>{uiText("Filter the timeline by event time. Use arrow keys for one step.")}</span>
    </div>
    {children}
  </div>;
}
