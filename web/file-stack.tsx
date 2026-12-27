import { uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import './file-stack.css';

export function Sheets() {
  return <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    <path d="m2 6 8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4"/>
  </svg>;
}

// Use the platform picker for type-ahead and keyboard navigation, including
// inside a scrollable tab strip. Keep the stack count visible when closed.
export function StackPicker({ suffix, files, value, pick, compact = false }: {
  suffix: string; files: { id: string; label: string }[]; value?: string; pick: (id: string) => void; compact?: boolean;
}) {
  const name = uiText("{0} {1} files", files.length, suffix.toUpperCase());
  return <label className="file-stack" title={name + ' · ' + files[0].label} onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <Sheets/>{compact ? files.length : name}<Icon name="chevron" size={11}/>
    <select aria-label={name} value={value ?? ''} onChange={e => pick(e.target.value)}>
      {!value && <option value="" disabled>{uiText("Choose a file")}</option>}
      {files.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
    </select>
  </label>;
}

export function WindowModes({ mode, change, tabs }: {
  mode: 'time' | 'split' | 'tabs'; change: (value: 'time' | 'split' | 'tabs') => void; tabs?: boolean;
}) {
  return <div className="studio-layout-modes" role="group" aria-label={uiText("Window layout")}>
    <button type="button" aria-pressed={mode === 'time'} onClick={() => change('time')}>{uiText("By time")}</button>
    <button type="button" aria-label={uiText("Studio layout")} aria-pressed={mode === 'split'} title={uiText("Show the Studio arrangement")} onClick={() => change('split')}>{uiText("Studio")}</button>
    {tabs && <button type="button" aria-label={uiText("Use tabs")} aria-pressed={mode === 'tabs'} onClick={() => change('tabs')}>{uiText("Tabs")}</button>}
  </div>;
}
