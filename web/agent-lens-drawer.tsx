import { uiLocale, uiText } from './i18n/messages.js';
import { useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import type { PerspectiveSummary } from '../src/perspective.js';
import { Icon } from './icons.js';

const styles = `
.rho-agent-lens {
  position: absolute;
  top: 12px;
  right: 12px;
  width: min(420px, calc(100% - 24px));
  max-height: calc(100% - 24px);
  z-index: 35;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--color-border, #d8dfdb);
  background: var(--color-surface, #ffffff);
  color: var(--color-ink, #1e2925);
  box-shadow: 0 18px 42px rgba(15, 23, 20, 0.16);
  overflow: hidden;
  font-size: 12.5px;
}
.rho-agent-lens-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-divider, #e8eeeb);
  background: var(--color-surface-subtle, #f7faf8);
}
.rho-agent-lens-head strong { font-size: 13px; display: flex; align-items: center; gap: 6px; }
.rho-agent-lens-body {
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rho-agent-lens-sec h4 {
  margin: 0 0 6px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-muted, #5a6a63);
}
.rho-agent-lens-pre {
  margin: 6px 0 0;
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid var(--color-divider, #e4ebe7);
  background: var(--color-surface-subtle, #f6f9f7);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  max-height: 240px;
  overflow: auto;
}
.rho-agent-lens-details {
  border: 1px solid var(--color-divider, #e4ebe7);
  border-radius: 8px;
  padding: 7px 10px;
  background: var(--color-surface-subtle, #f6f9f7);
}
.rho-agent-lens-details summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 550;
  color: var(--color-ink, #1e2925);
  user-select: none;
}
.rho-agent-lens-details summary small {
  font-weight: 400;
  color: var(--color-muted, #5a6a63);
}
.rho-agent-lens-raw-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 6px;
}
.rho-agent-lens-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.rho-agent-lens-pill {
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid var(--color-divider, #e4ebe7);
  background: var(--color-surface-subtle, #f9fbfa);
}
.rho-agent-lens-pill small { display: block; font-size: 10px; color: var(--color-muted, #5a6a63); }
.rho-agent-lens-pill strong { font-size: 14px; }
.rho-agent-lens-list {
  margin: 4px 0 0;
  padding-left: 16px;
  font-size: 11.5px;
  line-height: 1.45;
}
.rho-agent-lens-warn {
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--color-amber-line, rgba(217, 119, 6, 0.35));
  background: var(--color-amber-soft, rgba(254, 243, 199, 0.45));
  color: var(--color-amber-text, #78350f);
  font-size: 11.5px;
}
.rho-agent-lens-scan-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.rho-agent-lens-scan-img {
  width: 100%;
  border-radius: 8px;
  border: 1px solid var(--color-border, #d8dfdb);
  margin-top: 8px;
  background: #111827;
}
`;

export function AgentLensDrawer({
  client,
  projectId,
  perspective,
  agentDigest,
  onClose,
}: {
  client: BrowserClient;
  projectId: string;
  perspective: PerspectiveSummary | null;
  agentDigest: string;
  onClose: () => void;
}) {
  const [scanPreset, setScanPreset] = useState<'delta' | 'integrity' | 'gallery'>('delta');
  const [copiedDigest, setCopiedDigest] = useState(false);
  const [scanState, setScanState] = useState<{ loading: boolean; error: string; dataUrl: string | null; summary: string }>({
    loading: false,
    error: '',
    dataUrl: null,
    summary: '',
  });

  async function loadScan(preset: 'delta' | 'integrity' | 'gallery') {
    setScanPreset(preset);
    setScanState({ loading: true, error: '', dataUrl: null, summary: '' });
    try {
      const res: any = await client.call('visual.read', {
        projectId,
        mode: 'scan',
        preset,
        format: 'webp',
      } as never);
      const dataUrl = res?.image?.dataBase64
        ? `data:${res.image.mimeType ?? 'image/webp'};base64,${res.image.dataBase64}`
        : null;
      const summary = res?.scan?.summary ?? uiText("{0} scan tiles ({1})", res?.scan?.tiles?.length ?? 0, res?.source ?? 'scan');
      setScanState({ loading: false, error: '', dataUrl, summary });
    } catch (e: any) {
      setScanState({
        loading: false,
        error: e?.error?.message ?? e?.message ?? uiText("Could not render Agent scan sheet."),
        dataUrl: null,
        summary: '',
      });
    }
  }

  const leg = perspective?.legibility;

  return (
    <aside className="rho-agent-lens" role="dialog" aria-label={uiText("Agent Projection Mirror")}>
      <style>{styles}</style>
      <header className="rho-agent-lens-head">
        <strong><Icon name="eye" size={14} /> {uiText("Agent Lens · What the Agent Sees")}</strong>
        <button type="button" className="icon-button" aria-label={uiText("Close Agent Lens")} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <div className="rho-agent-lens-body">
        <div className="rho-agent-lens-grid">
          <div className="rho-agent-lens-pill">
            <small>{uiText("Updated (Δ)")}</small>
            <strong>{leg?.flipped.length ?? 0}</strong>
          </div>
          <div className="rho-agent-lens-pill">
            <small>{uiText("Intact Read-Only (K)")}</small>
            <strong>{leg?.intactK.length ?? 0}</strong>
          </div>
          <div className="rho-agent-lens-pill">
            <small>{uiText("Open / Deferred")}</small>
            <strong>{leg?.openOrDeferred.length ?? 0}</strong>
          </div>
        </div>

        {leg?.claimGrounding && leg.claimGrounding.total > 0 && (
          <div className="rho-agent-lens-sec">
            <h4>{uiText("Note Claim Grounding (")}{leg.claimGrounding.total})</h4>
            <p style={{ margin: 0, fontSize: '11.5px', lineHeight: 1.45, color: 'var(--color-muted, #5a6a63)' }}>
              <strong>{leg.claimGrounding.made}</strong> {uiText("step-backed ·")} <strong>{leg.claimGrounding.named}</strong> {uiText("file-named ·")} <strong>{leg.claimGrounding.ungrounded}</strong> {uiText("unlinked prose")}
              {leg.claimGrounding.ungrounded > 0 ? (" " + uiText("(statements in project-notes.md naming no project file or recorded step).")) : '.'}
            </p>
          </div>
        )}

        {(leg?.partialPropagationRisks.length ?? 0) > 0 && (
          <div className="rho-agent-lens-warn" role="status">
            <strong>{uiText("Partial-propagation risks detected:")}</strong>
            <ul className="rho-agent-lens-list">
              {leg!.partialPropagationRisks.map((r, i) => (
                <li key={i}>{r.reason}</li>
              ))}
            </ul>
          </div>
        )}

        {(leg?.viewDrift.length ?? 0) > 0 && (
          <div className="rho-agent-lens-warn" role="status">
            <strong>{uiText("Human Studio view drift:")}</strong>
            <ul className="rho-agent-lens-list">
              {leg!.viewDrift.map((d, i) => (
                <li key={i}>{d.reason}</li>
              ))}
            </ul>
          </div>
        )}

        <section className="rho-agent-lens-sec">
          <h4>{uiText("Work state context")}</h4>
          <details className="rho-agent-lens-details">
            <summary>
              <span>{uiText("Raw prompt block")}</span>
              <small>{agentDigest ? uiText("{0} chars", agentDigest.length.toLocaleString(uiLocale())) : uiText("Empty")}</small>
            </summary>
            {agentDigest && (
              <div className="rho-agent-lens-raw-bar">
                <button
                  type="button"
                  className="small-button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(agentDigest).then(() => {
                      setCopiedDigest(true);
                      setTimeout(() => setCopiedDigest(false), 1600);
                    }, () => undefined);
                  }}
                >
                  {copiedDigest ? uiText("Copied") : uiText("Copy digest")}
                </button>
              </div>
            )}
            <pre className="rho-agent-lens-pre">{agentDigest || uiText("(No work digest available.)")}</pre>
          </details>
        </section>

        {(leg?.intactK.length ?? 0) > 0 && (
          <section className="rho-agent-lens-sec">
            <h4>{uiText("Read-Only Referenced Branches (0 recorded writes in active line)")}</h4>
            <ul className="rho-agent-lens-list">
              {leg!.intactK.map(p => <li key={p}><code>{p}</code></li>)}
            </ul>
          </section>
        )}

        <section className="rho-agent-lens-sec">
          <h4>{uiText("Agent Visual Scan Sheet (High-Density Contact Sheet)")}</h4>
          <div className="rho-agent-lens-scan-bar">
            {(['delta', 'integrity', 'gallery'] as const).map(preset => (
              <button
                key={preset}
                type="button"
                className={'small-button' + (scanPreset === preset && scanState.dataUrl ? ' active' : '')}
                disabled={scanState.loading}
                onClick={() => void loadScan(preset)}
              >
                {scanState.loading && scanPreset === preset ? uiText("Scanning {0}…", preset) : uiText("Scan: {0}", preset)}
              </button>
            ))}
          </div>
          {scanState.error && <p className="inline-error" role="alert">{scanState.error}</p>}
          {scanState.summary && <p style={{ margin: '6px 0 0', opacity: 0.8 }}>{scanState.summary}</p>}
          {scanState.dataUrl && (
            <img className="rho-agent-lens-scan-img" src={scanState.dataUrl} alt={uiText("Agent visual scan sheet ({0})", scanPreset)} />
          )}
        </section>
      </div>
    </aside>
  );
}
