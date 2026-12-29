import { useState } from 'react';
import { uiText } from '../i18n/messages.js';

export type ImageScale = 'fit' | number;

export function ImageZoom({ scale, rendered, onChange, inspecting }: {
  scale: ImageScale; rendered: number; inspecting?: boolean; onChange: (scale: ImageScale) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const percent = (scale === 'fit' ? rendered : scale) * 100;
  const label = String(Math.round(percent * 10) / 10);
  const step = (direction: number) => {
    const next = direction > 0 ? Math.ceil(percent * 1.25) : Math.floor(percent / 1.25);
    onChange(Math.max(1, Math.min(800, next)) / 100);
  };
  const hint = uiText("Enter 1–800% or use Ctrl/⌘ + mouse wheel over the image");
  return <span className="segmented image-zoom" data-sticky-pin={inspecting || undefined} role="group" aria-label={uiText("Figure size")}>
    <button aria-pressed={scale === 'fit'} onClick={() => onChange('fit')}>{uiText("Fit")}</button>
    <button className="zoom-step" aria-label={uiText("Zoom out")} title={uiText("Zoom out")} disabled={percent <= 1} onClick={() => step(-1)}>−</button>
    <label title={hint}>
      <input aria-label={uiText("Image zoom percentage")} inputMode="decimal" value={draft ?? label} maxLength={8}
        onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== null) {
            const text = draft.trim().replace(/%$/, '').replace(',', '.');
            const value = Number(text);
            if (/^\d+(\.\d+)?$/.test(text) && value >= 1 && value <= 800) onChange(value / 100);
          }
          setDraft(null);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.stopPropagation();
            setDraft(null);
            event.currentTarget.select();
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            setDraft(null);
            step(event.key === 'ArrowUp' ? 1 : -1);
          }
        }} />%
    </label>
    <button className="zoom-step" aria-label={uiText("Zoom in")} title={uiText("Zoom in")} disabled={percent >= 800} onClick={() => step(1)}>+</button>
    <button aria-pressed={scale === 1} aria-label={uiText("Actual size")} onClick={() => onChange(1)}>100%</button>
    <button aria-pressed={scale === 2} aria-label={uiText("Double size")} onClick={() => onChange(2)}>200%</button>
  </span>;
}
