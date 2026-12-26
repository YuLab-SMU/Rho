import { useLanguage } from './i18n/index.js';
import { themeModes, themePresets, useTheme } from './theme.js';

/**
 * Compact live Appearance switcher rendered inside the Settings & tools popover.
 * Switching mode (System / Light / Dark) or palette
 * takes effect immediately without closing the menu so themes can be compared in place.
 */
export function ThemeSwitcher() {
  const { t } = useLanguage();
  const { mode, preset, resolvedScheme, setMode, setPreset } = useTheme();
  return (
    <div className="theme-panel" role="group" aria-label={t.appearance}>
      <div className="theme-mode-seg" role="group" aria-label={t.colorMode}>
        {themeModes.map(entry => {
          const active = mode === entry;
          return (
            <button
              key={entry}
              type="button"
              className={'theme-mode-btn' + (active ? ' active' : '')}
              aria-pressed={active}
              onClick={() => setMode(entry)}
            >
              {active && <span className="theme-mode-pill" aria-hidden="true" />}
              <span className="theme-mode-label">{t[entry]}</span>
            </button>
          );
        })}
      </div>
      <div className="theme-preset-grid" role="group" aria-label={t.themePalette}>
        {themePresets.map(item => {
          const active = preset === item.id;
          const swatch = item.swatch[resolvedScheme];
          return (
            <button
              key={item.id}
              type="button"
              title={`${t[item.id]} — ${t[`${item.id}Hint`]}`}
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
              <span className="theme-preset-name">{t[item.id]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
