import { useLanguage } from './i18n/index.js';
import { Icon } from './icons.js';
import { hasPaletteOverride, themeModes, themePresets, useTheme } from './theme.js';

/**
 * Compact live Appearance switcher rendered inside the Settings & tools popover.
 * Mode (System / Light / Dark) and quick preset dots apply live in place;
 * clicking "Customize theme…" opens the full Rho Theme Studio.
 */
export function ThemeSwitcher({ onOpenStudio }: { onOpenStudio?: () => void }) {
  const { t } = useLanguage();
  const { mode, preset, resolvedScheme, customId, custom, saved, isCustomized, setMode, setPreset } = useTheme();
  const activeSaved = customId ? saved.find(s => s.id === customId) ?? null : null;
  const hasColors = hasPaletteOverride(custom, resolvedScheme);
  const activeBadge = activeSaved?.name ?? (hasColors ? t.customTheme : t[preset]);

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
      <div className="theme-preset-strip" role="group" aria-label={t.themePalette}>
        {themePresets.map(item => {
          const active = !activeSaved && !hasColors && preset === item.id;
          const swatch = item.swatch[resolvedScheme];
          return (
            <button
              key={item.id}
              type="button"
              title={`${t[item.id]} — ${t[`${item.id}Hint`]}`}
              aria-label={t[item.id]}
              className={'theme-dot-btn' + (active ? ' active' : '')}
              aria-pressed={active}
              onClick={() => setPreset(item.id)}
            >
              <span className="theme-swatch" aria-hidden="true">
                <span className="theme-swatch-side" style={{ background: swatch.chrome }} />
                <span className="theme-swatch-main" style={{ background: swatch.surface }}>
                  <span className="theme-swatch-dot" style={{ background: swatch.accent }} />
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {onOpenStudio && (
        <button
          type="button"
          className={'theme-studio-launch' + (isCustomized || activeSaved ? ' customized' : '')}
          onClick={onOpenStudio}
        >
          <Icon name="palette" size={14} />
          <span className="theme-studio-launch-label">{t.customizeTheme}</span>
          <span className="theme-studio-launch-tag">{activeBadge}</span>
        </button>
      )}
    </div>
  );
}
