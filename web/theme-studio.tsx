import { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import {
  autoFixAccentContrast,
  autoFixInkContrast,
  contrastRatio,
  deriveCustomTokens,
  effectivePaletteSeeds,
  exportThemeJson,
  hasPaletteOverride,
  importThemeJson,
  normalizeHex,
  presetSwatchFor,
  studioThemeSeeds,
  themeFontSizes,
  themeModes,
  themePresets,
  useTheme,
  type ResolvedScheme,
  type ThemeCanvasGrid,
  type ThemeContrast,
  type ThemeMonoFont,
  type ThemeRadiusStyle,
  type ThemeSyntaxStyle,
  type ThemeUiFont,
} from './theme.js';
import './theme-studio.css';

const QUICK_ACCENTS: Record<ResolvedScheme, readonly string[]> = {
  light: ['#5046c8', '#2558b8', '#0e7490', '#1e6b52', '#9c4f24', '#be185d', '#b45309', '#262626'],
  dark: ['#aba6ff', '#5e97f6', '#67c7e0', '#34a87e', '#db8650', '#f472b6', '#e59c45', '#d4d4d8'],
};

const SEED_LABELS: Record<string, () => string> = {
  'nordic-lab': () => uiText("Nordic Lab"),
  'midnight-cobalt': () => uiText("Midnight Cobalt"),
  'solar-amber': () => uiText("Amber Chalk"),
  'jade-monograph': () => uiText("Jade Monograph"),
  'rose-quartz': () => uiText("Rose Editorial"),
  'monochrome-ink': () => uiText("Monochrome Print"),
};

function ColorRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value.toUpperCase());
  useEffect(() => { setDraft(value.toUpperCase()); }, [value]);

  function commitDraft(nextRaw: string) {
    setDraft(nextRaw);
    const norm = normalizeHex(nextRaw);
    if (norm) onChange(norm);
  }

  return (
    <div className="ts-color-row">
      <div className="ts-color-copy">
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </div>
      <div className="ts-color-inputs">
        <label className="ts-swatch-picker" aria-label={label}>
          <input
            type="color"
            value={normalizeHex(value) ?? '#000000'}
            onChange={e => onChange(e.target.value)}
          />
          <span className="ts-swatch-chip" style={{ background: value }} aria-hidden="true" />
        </label>
        <input
          type="text"
          className="ts-hex-input"
          spellCheck={false}
          aria-label={`${label} hex`}
          value={draft}
          onChange={e => commitDraft(e.target.value)}
          onBlur={() => setDraft(value.toUpperCase())}
        />
      </div>
    </div>
  );
}

export function ThemeStudioDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLanguage();
  const theme = useTheme();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [editScheme, setEditScheme] = useState<ResolvedScheme>(theme.resolvedScheme);
  const [saveName, setSaveName] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      setEditScheme(theme.resolvedScheme);
      setFeedback(null);
      setShareOpen(false);
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 3200);
    return () => clearTimeout(timer);
  }, [feedback]);

  const seeds = useMemo(
    () => effectivePaletteSeeds(theme.preset, editScheme, theme.custom),
    [theme.preset, editScheme, theme.custom],
  );
  const previewTokens = useMemo(
    () => deriveCustomTokens(theme.preset, editScheme, theme.custom),
    [theme.preset, editScheme, theme.custom],
  );

  const inkContrast = useMemo(() => contrastRatio(seeds.surface, seeds.ink), [seeds.surface, seeds.ink]);
  const accentContrast = useMemo(() => contrastRatio(seeds.surface, seeds.accent), [seeds.surface, seeds.accent]);
  const contrastNeedsFix = inkContrast < 4.5 || accentContrast < 3.0;
  const schemeCustomized = hasPaletteOverride(theme.custom, editScheme);

  function selectEditScheme(next: ResolvedScheme) {
    setEditScheme(next);
    // Switching which scheme is edited also switches active preview mode so the user sees it live!
    if (theme.resolvedScheme !== next) theme.setMode(next);
  }

  function handleAutoFixContrast() {
    const fixedInk = autoFixInkContrast(seeds.surface, seeds.ink, editScheme);
    const fixedAccent = autoFixAccentContrast(seeds.surface, seeds.accent, editScheme);
    theme.updateSchemePalette(editScheme, { ink: fixedInk, accent: fixedAccent });
    setFeedback({ tone: 'ok', text: uiText("Adjusted text and accent contrast for readability.") });
  }

  function handleSaveCustom() {
    const name = saveName.trim();
    if (!name) return;
    const saved = theme.saveCustomTheme(name);
    if (saved) {
      setSaveName('');
      setFeedback({ tone: 'ok', text: uiText("Saved theme “{0}”.", saved.name) });
    }
  }

  async function handleCopyJson() {
    try {
      await navigator.clipboard.writeText(exportThemeJson(saveName || undefined));
      setFeedback({ tone: 'ok', text: uiText("Copied theme JSON to clipboard.") });
    } catch {
      setFeedback({ tone: 'error', text: uiText("Could not copy theme JSON.") });
    }
  }

  function handleImportJson() {
    const res = importThemeJson(importText);
    if (!res.ok) {
      setFeedback({ tone: 'error', text: res.error });
      return;
    }
    setImportText('');
    setShareOpen(false);
    setFeedback({ tone: 'ok', text: uiText("Applied imported theme “{0}”.", res.name) });
  }

  return (
    <dialog
      ref={dialogRef}
      className="ts-dialog"
      aria-labelledby="ts-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === dialogRef.current) onClose(); }}
    >
      {open && (
        <div className="ts-shell">
          <header className="ts-head">
            <div className="ts-head-left">
              <span className="ts-head-icon" aria-hidden="true"><Icon name="palette" size={17} /></span>
              <div>
                <h2 id="ts-title">{uiText("Theme Studio")}</h2>
                <p>{uiText("Craft colors, canvas texture, syntax palette, and typography for your Rho workspace.")}</p>
              </div>
            </div>
            <button type="button" className="icon-button" aria-label={t.close} onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </header>

          <div className="ts-body">
            {/* Left column: Structured controls */}
            <div className="ts-controls">
              {/* 1. Color mode */}
              <section className="ts-section">
                <div className="ts-section-head">
                  <h3>{t.colorMode}</h3>
                  <div className="ts-seg" role="group" aria-label={t.colorMode}>
                    {themeModes.map(m => (
                      <button
                        key={m}
                        type="button"
                        className={theme.mode === m ? 'active' : ''}
                        aria-pressed={theme.mode === m}
                        onClick={() => {
                          theme.setMode(m);
                          if (m === 'light' || m === 'dark') setEditScheme(m);
                        }}
                      >
                        {t[m]}
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              {/* 2. Built-in presets & Studio inspiration seeds */}
              <section className="ts-section">
                <div className="ts-section-head">
                  <h3>{uiText("Base palettes")}</h3>
                </div>
                <div className="ts-preset-grid">
                  {themePresets.map(p => {
                    const sw = p.swatch[editScheme];
                    const active = !theme.customId && !schemeCustomized && theme.preset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={'ts-preset-card' + (active ? ' active' : '')}
                        aria-pressed={active}
                        onClick={() => theme.setPreset(p.id)}
                      >
                        <span className="ts-mini-swatch" aria-hidden="true">
                          <span style={{ background: sw.chrome }} />
                          <span style={{ background: sw.surface }} />
                          <span style={{ background: sw.accent }} />
                        </span>
                        <span className="ts-preset-label">
                          <strong>{t[p.id]}</strong>
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="ts-sub-head">
                  <span>{uiText("Rho studio inspirations")}</span>
                </div>
                <div className="ts-seed-grid">
                  {studioThemeSeeds.map(seed => {
                    const sw = seed[editScheme];
                    const active = seeds.canvas === sw.canvas && seeds.accent === sw.accent;
                    const label = SEED_LABELS[seed.id]?.() ?? seed.name;
                    return (
                      <button
                        key={seed.id}
                        type="button"
                        data-seed-id={seed.id}
                        className={'ts-seed-pill' + (active ? ' active' : '')}
                        title={seed.hint}
                        onClick={() => theme.applyStudioSeed(seed)}
                      >
                        <span className="ts-seed-dots" aria-hidden="true">
                          <span style={{ background: sw.canvas }} />
                          <span style={{ background: sw.accent }} />
                        </span>
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                {theme.saved.length > 0 && (
                  <>
                    <div className="ts-sub-head">
                      <span>{uiText("My saved themes")}</span>
                    </div>
                    <div className="ts-saved-list">
                      {theme.saved.map(item => {
                        const sw = effectivePaletteSeeds(item.basePreset, editScheme, item.custom);
                        const active = theme.customId === item.id;
                        return (
                          <div key={item.id} className={'ts-saved-chip' + (active ? ' active' : '')}>
                            <button
                              type="button"
                              className="ts-saved-apply"
                              onClick={() => theme.applySavedCustomTheme(item.id)}
                            >
                              <span className="ts-seed-dots" aria-hidden="true">
                                <span style={{ background: sw.canvas }} />
                                <span style={{ background: sw.accent }} />
                              </span>
                              <span>{item.name}</span>
                            </button>
                            <button
                              type="button"
                              className="ts-saved-del"
                              aria-label={uiText("Delete saved theme {0}", item.name)}
                              title={uiText("Delete")}
                              onClick={() => theme.deleteSavedCustomTheme(item.id)}
                            >
                              <Icon name="close" size={11} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </section>

              {/* 3. Custom color palette studio */}
              <section className="ts-section">
                <div className="ts-section-head">
                  <h3>{uiText("Custom colors")}</h3>
                  <div className="ts-seg" role="group" aria-label={uiText("Palette scheme to edit")}>
                    <button
                      type="button"
                      className={editScheme === 'light' ? 'active' : ''}
                      aria-pressed={editScheme === 'light'}
                      onClick={() => selectEditScheme('light')}
                    >
                      <Icon name="sun" size={12} />
                      <span>{t.light}</span>
                    </button>
                    <button
                      type="button"
                      className={editScheme === 'dark' ? 'active' : ''}
                      aria-pressed={editScheme === 'dark'}
                      onClick={() => selectEditScheme('dark')}
                    >
                      <Icon name="moon" size={12} />
                      <span>{t.dark}</span>
                    </button>
                  </div>
                </div>

                <div className="ts-color-card">
                  <ColorRow
                    label={uiText("Canvas background")}
                    hint={uiText("Workspace ground & sidebar chrome")}
                    value={seeds.canvas}
                    onChange={canvas => theme.updateSchemePalette(editScheme, { canvas })}
                  />
                  <ColorRow
                    label={uiText("Card surface")}
                    hint={uiText("Panels, editors & floating drawers")}
                    value={seeds.surface}
                    onChange={surface => theme.updateSchemePalette(editScheme, { surface })}
                  />
                  <ColorRow
                    label={uiText("Foreground ink")}
                    hint={uiText("Primary headings & body text")}
                    value={seeds.ink}
                    onChange={ink => theme.updateSchemePalette(editScheme, { ink })}
                  />
                  <ColorRow
                    label={uiText("Accent")}
                    hint={uiText("Active selections, buttons & graph flow")}
                    value={seeds.accent}
                    onChange={accent => theme.updateSchemePalette(editScheme, { accent })}
                  />
                  <div className="ts-quick-accents" role="group" aria-label={uiText("Quick accent colors")}>
                    <span className="ts-quick-label">{uiText("Quick accents")}</span>
                    <div className="ts-quick-dots">
                      {QUICK_ACCENTS[editScheme].map(hex => (
                        <button
                          key={hex}
                          type="button"
                          className={'ts-accent-dot' + (seeds.accent.toLowerCase() === hex ? ' active' : '')}
                          style={{ background: hex }}
                          aria-label={hex}
                          title={hex}
                          onClick={() => theme.updateSchemePalette(editScheme, { accent: hex })}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* Live WCAG contrast meter */}
                <div className={'ts-contrast-bar' + (contrastNeedsFix ? ' warn' : ' ok')}>
                  <div className="ts-contrast-metrics">
                    <span>
                      {uiText("Text contrast")}: <strong>{inkContrast.toFixed(1)}:1</strong>{' '}
                      <em>{inkContrast >= 7 ? 'AAA' : inkContrast >= 4.5 ? 'AA' : uiText("Low")}</em>
                    </span>
                    <span>
                      {uiText("Accent")}: <strong>{accentContrast.toFixed(1)}:1</strong>{' '}
                      <em>{accentContrast >= 4.5 ? 'AA' : accentContrast >= 3 ? 'AA Large' : uiText("Low")}</em>
                    </span>
                  </div>
                  <div className="ts-contrast-actions">
                    {contrastNeedsFix && (
                      <button type="button" className="small-button" onClick={handleAutoFixContrast}>
                        {uiText("Auto-fix contrast")}
                      </button>
                    )}
                    {schemeCustomized && (
                      <button
                        type="button"
                        className="text-button ts-reset-scheme"
                        onClick={() => {
                          const base = presetSwatchFor(theme.preset, editScheme);
                          theme.resetCustomization(editScheme);
                          setFeedback({ tone: 'ok', text: uiText("Reset {0} colors to {1}.", t[editScheme], t[theme.preset]) });
                          void base;
                        }}
                      >
                        {uiText("Reset colors")}
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* 4. Rho Workbench Craft: Contrast, Grid, Syntax, Typography, Radius */}
              <section className="ts-section">
                <div className="ts-section-head">
                  <h3>{uiText("Workbench craft")}</h3>
                </div>
                <div className="ts-craft-list">
                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Contrast")}</strong>
                      <small>{uiText("Sharper borders and secondary text")}</small>
                    </div>
                    <div className="ts-seg">
                      {([
                        { id: 'default', label: uiText("Default") },
                        { id: 'high', label: uiText("High") },
                      ] as Array<{ id: ThemeContrast; label: string }>).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={theme.custom.contrast === opt.id ? 'active' : ''}
                          aria-pressed={theme.custom.contrast === opt.id}
                          onClick={() => theme.updateCustomization({ contrast: opt.id })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Canvas texture")}</strong>
                      <small>{uiText("Background grid for Work Graph & Studio")}</small>
                    </div>
                    <div className="ts-seg">
                      {([
                        { id: 'dots', label: uiText("Dots") },
                        { id: 'crosshair', label: uiText("Lab grid") },
                        { id: 'clean', label: uiText("Clean") },
                      ] as Array<{ id: ThemeCanvasGrid; label: string }>).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={theme.custom.grid === opt.id ? 'active' : ''}
                          aria-pressed={theme.custom.grid === opt.id}
                          onClick={() => theme.updateCustomization({ grid: opt.id })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Code syntax")}</strong>
                      <small>{uiText("Token palette for R, Python & Markdown")}</small>
                    </div>
                    <div className="ts-seg">
                      {([
                        { id: 'match', label: uiText("Theme") },
                        { id: 'lab', label: uiText("Crisp Lab") },
                        { id: 'editorial', label: uiText("Editorial") },
                        { id: 'mono', label: uiText("Mono") },
                      ] as Array<{ id: ThemeSyntaxStyle; label: string }>).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={theme.custom.syntax === opt.id ? 'active' : ''}
                          aria-pressed={theme.custom.syntax === opt.id}
                          onClick={() => theme.updateCustomization({ syntax: opt.id })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Interface font")}</strong>
                    </div>
                    <div className="ts-seg">
                      {([
                        { id: 'system', label: t.system },
                        { id: 'sans', label: uiText("Clean Sans") },
                        { id: 'serif', label: uiText("Serif") },
                      ] as Array<{ id: ThemeUiFont; label: string }>).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={theme.custom.uiFont === opt.id ? 'active' : ''}
                          aria-pressed={theme.custom.uiFont === opt.id}
                          onClick={() => theme.updateCustomization({ uiFont: opt.id })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Code font")}</strong>
                    </div>
                    <div className="ts-seg">
                      {([
                        { id: 'system', label: t.system },
                        { id: 'sf-mono', label: 'SF Mono' },
                        { id: 'jetbrains', label: 'JetBrains' },
                      ] as Array<{ id: ThemeMonoFont; label: string }>).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={theme.custom.monoFont === opt.id ? 'active' : ''}
                          aria-pressed={theme.custom.monoFont === opt.id}
                          onClick={() => theme.updateCustomization({ monoFont: opt.id })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Font size")}</strong>
                    </div>
                    <div className="ts-seg">
                      {themeFontSizes.map(sz => (
                        <button
                          key={sz}
                          type="button"
                          className={theme.custom.fontSize === sz ? 'active' : ''}
                          aria-pressed={theme.custom.fontSize === sz}
                          onClick={() => theme.updateCustomization({ fontSize: sz })}
                        >
                          {sz}px
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="ts-craft-row">
                    <div>
                      <strong>{uiText("Corner style")}</strong>
                    </div>
                    <div className="ts-seg">
                      {([
                        { id: 'sharp', label: uiText("Sharp") },
                        { id: 'balanced', label: uiText("Balanced") },
                        { id: 'rounded', label: uiText("Soft") },
                      ] as Array<{ id: ThemeRadiusStyle; label: string }>).map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          className={theme.custom.radius === opt.id ? 'active' : ''}
                          aria-pressed={theme.custom.radius === opt.id}
                          onClick={() => theme.updateCustomization({ radius: opt.id })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>

              {/* 5. Save custom theme & Share JSON */}
              <section className="ts-section">
                <div className="ts-save-row">
                  <input
                    type="text"
                    value={saveName}
                    maxLength={40}
                    placeholder={uiText("Save current look as… (e.g. Night Lab)")}
                    aria-label={uiText("Custom theme name")}
                    onChange={e => setSaveName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleSaveCustom(); } }}
                  />
                  <button type="button" className="small-button" disabled={!saveName.trim()} onClick={handleSaveCustom}>
                    <Icon name="bookmark" size={13} />
                    <span>{uiText("Save theme")}</span>
                  </button>
                </div>

                {shareOpen && (
                  <div className="ts-share-box">
                    <div className="ts-share-head">
                      <strong>{uiText("Import or export Rho theme JSON")}</strong>
                      <button type="button" className="small-button" onClick={() => void handleCopyJson()}>
                        <Icon name="copy" size={12} />
                        <span>{uiText("Copy current JSON")}</span>
                      </button>
                    </div>
                    <textarea
                      rows={4}
                      spellCheck={false}
                      value={importText}
                      onChange={e => setImportText(e.target.value)}
                      placeholder={uiText("Paste a rho.theme/1 JSON snippet here…")}
                    />
                    <div className="ts-share-actions">
                      <button type="button" className="small-button primary" disabled={!importText.trim()} onClick={handleImportJson}>
                        {uiText("Apply JSON")}
                      </button>
                    </div>
                  </div>
                )}

                {feedback && (
                  <p className={'ts-feedback ' + feedback.tone} role="status">{feedback.text}</p>
                )}
              </section>
            </div>

            {/* Right column: Sticky live Mini Rho Workbench preview */}
            <aside className="ts-preview-col" aria-label={uiText("Live workspace preview")}>
              <div className="ts-preview-caption">
                <span>{uiText("Live preview")}</span>
                <em>{editScheme === 'dark' ? t.dark : t.light} · {theme.custom.fontSize}px</em>
              </div>
              <div
                className="ts-preview-frame"
                data-preview-grid={theme.custom.grid}
                data-preview-radius={theme.custom.radius}
                style={previewTokens as React.CSSProperties}
              >
                {/* Mini Chrome & Topbar */}
                <div className="ts-prev-bar">
                  <div className="ts-prev-dots"><span /><span /><span /></div>
                  <div className="ts-prev-tabs">
                    <span>{t.overview}</span>
                    <span className="active">{t.studio}</span>
                    <span>{t.graph}</span>
                  </div>
                  <span className="ts-prev-pill">Agent</span>
                </div>

                <div className="ts-prev-main">
                  {/* Mini Sidebar */}
                  <div className="ts-prev-side">
                    <div className="ts-prev-item active">DESeq2.R</div>
                    <div className="ts-prev-item">counts.csv</div>
                    <div className="ts-prev-item muted">volcano.svg</div>
                  </div>

                  {/* Mini Canvas: Work Graph + Code Cell */}
                  <div className="ts-prev-stage">
                    <div className="ts-prev-graph">
                      <div className="ts-prev-node">
                        <span className="ts-prev-node-kicker">{uiText("Decision")}</span>
                        <strong>{uiText("Paired batch model")}</strong>
                      </div>
                      <svg className="ts-prev-edge" viewBox="0 0 32 16" aria-hidden="true">
                        <path d="M2 8 C12 8, 20 8, 30 8" stroke="var(--color-edge-flow)" strokeWidth="2" fill="none" />
                        <circle cx="30" cy="8" r="2.5" fill="var(--color-accent)" />
                      </svg>
                      <div className="ts-prev-node active">
                        <span className="ts-prev-node-kicker">{uiText("Output")}</span>
                        <strong>{uiText("1,412 DEGs")}</strong>
                      </div>
                    </div>

                    <div className="ts-prev-code">
                      <div className="ts-prev-code-head">
                        <span>analysis.R</span>
                        <span className="ts-prev-run-btn">{uiText("Run")}</span>
                      </div>
                      <pre>
                        <code>
                          <span className="rho-tok-comment"># Paired KO vs WT contrast{'\n'}</span>
                          <span className="rho-tok-keyword">library</span>(<span className="rho-tok-string">"DESeq2"</span>){'\n'}
                          fit &lt;- <span className="rho-tok-function">DESeq</span>(dds, quiet = <span className="rho-tok-keyword">TRUE</span>){'\n'}
                          res &lt;- <span className="rho-tok-function">results</span>(fit, alpha = <span className="rho-tok-number">0.05</span>)
                        </code>
                      </pre>
                    </div>
                  </div>
                </div>
              </div>
              <p className="ts-preview-hint">{uiText("Changes apply immediately across your entire Rho workspace and sync across tabs.")}</p>
            </aside>
          </div>

          <footer className="ts-foot">
            <div className="ts-foot-left">
              <button type="button" className="small-button" onClick={() => setShareOpen(v => !v)}>
                <Icon name="braces" size={13} />
                <span>{shareOpen ? uiText("Hide JSON") : uiText("Import / Export JSON")}</span>
              </button>
              {theme.isCustomized && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    theme.resetCustomization();
                    setFeedback({ tone: 'ok', text: uiText("Reset all theme customizations to defaults.") });
                  }}
                >
                  {uiText("Reset all")}
                </button>
              )}
            </div>
            <button type="button" className="primary" onClick={onClose}>
              {t.done}
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
