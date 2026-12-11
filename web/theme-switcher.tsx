import { motion } from 'motion/react';
import { themeModes, themePresets, useTheme } from './theme.js';
import { springs } from './ui/index.js';

/**
 * Compact live Appearance switcher rendered inside the Settings & tools popover.
 * Switching mode (System / Light / Dark) or palette (Sage / Warm Paper / Graphite / Obsidian)
 * takes effect immediately without closing the menu so themes can be compared in place.
 */
export function ThemeSwitcher() {
  const { mode, preset, resolvedScheme, setMode, setPreset } = useTheme();
  return (
    <div className="theme-panel" role="group" aria-label="Appearance">
      <div className="theme-mode-seg" role="group" aria-label="Color mode">
        {themeModes.map(entry => {
          const active = mode === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              className={'theme-mode-btn' + (active ? ' active' : '')}
              aria-pressed={active}
              onClick={() => setMode(entry.id)}
            >
              {active && <motion.span layoutId="rho-theme-mode-pill" className="theme-mode-pill" transition={springs.pill} aria-hidden="true" />}
              <span className="theme-mode-label">{entry.label}</span>
            </button>
          );
        })}
      </div>
      <div className="theme-preset-grid" role="group" aria-label="Theme palette">
        {themePresets.map(item => {
          const active = preset === item.id;
          const swatch = item.swatch[resolvedScheme];
          return (
            <button
              key={item.id}
              type="button"
              title={`${item.label} — ${item.tagline}`}
              className={'theme-preset-btn' + (active ? ' active' : '')}
              aria-pressed={active}
              onClick={() => setPreset(item.id)}
            >
              <span className="theme-swatch" aria-hidden="true">
                <span className="theme-swatch-side" style={{ background: swatch.chrome }} />
                <span className="theme-swatch-main" style={{ background: swatch.surface }}>
                  <span className="theme-swatch-dot" style={{ background: swatch.accent }} />
                </span>
              </span>
              <span className="theme-preset-name">{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
