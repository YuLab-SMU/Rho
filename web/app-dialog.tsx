import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { LocalAppIcon, LocalAppSummary, SaveLocalAppInput } from '../src/browser.js';
import { trapTab } from './home.js';
import { uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import { ActionButton } from './ui/index.js';
import './app-view.css';

const ICON_OPTIONS: ReadonlyArray<{ id: LocalAppIcon; label: string }> = [
  { id: 'grid', label: 'App' },
  { id: 'server', label: 'Server' },
  { id: 'chart', label: 'Chart' },
  { id: 'prompt', label: 'Terminal' },
  { id: 'globe', label: 'Web' },
  { id: 'layers', label: 'Layers' },
  { id: 'spark', label: 'AI' },
  { id: 'monitor', label: 'Monitor' },
];

const PRESETS: ReadonlyArray<{ name: string; url: string; icon: LocalAppIcon; command?: string; description: string }> = [
  { name: 'TensorBoard', url: 'http://127.0.0.1:6006', icon: 'chart', command: 'tensorboard --logdir . --port 6006', description: 'Training metrics & curves' },
  { name: 'MLflow', url: 'http://127.0.0.1:5000', icon: 'layers', command: 'mlflow ui --host 127.0.0.1 --port 5000', description: 'Experiment tracking UI' },
  { name: 'Jupyter', url: 'http://127.0.0.1:8888', icon: 'prompt', description: 'Local Jupyter server' },
  { name: 'Open WebUI', url: 'http://127.0.0.1:3000', icon: 'spark', description: 'Local or SSH-forwarded Open WebUI' },
  { name: 'Marimo', url: 'http://127.0.0.1:2718', icon: 'workflow', description: 'Reactive Python notebook app' },
];

export function LocalAppDialog({
  editing,
  saving,
  error,
  onSave,
  onClose,
}: {
  editing: LocalAppSummary | null;
  saving: boolean;
  error: string;
  onSave: (input: SaveLocalAppInput, openAfter: boolean) => Promise<void> | void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(editing?.name ?? '');
  const [url, setUrl] = useState(editing?.url ?? '');
  const [command, setCommand] = useState(editing?.command ?? '');
  const [description, setDescription] = useState(editing?.kind === 'custom' && editing.description !== editing.url ? editing.description : '');
  const [icon, setIcon] = useState<LocalAppIcon>(editing?.icon ?? 'grid');

  useEffect(() => {
    dialog.current?.showModal();
    nameRef.current?.focus();
  }, []);

  const valid = name.trim().length > 0 && url.trim().length > 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || saving) return;
    void onSave(
      {
        ...(editing ? { id: editing.id } : {}),
        name: name.trim(),
        url: url.trim(),
        ...(command.trim() ? { command: command.trim() } : { command: '' }),
        ...(description.trim() ? { description: description.trim() } : { description: '' }),
        icon,
      },
      !editing,
    );
  }

  return (
    <dialog
      ref={dialog}
      className="sheet app-dialog"
      aria-labelledby="app-dialog-title"
      onKeyDown={e => {
        if (e.key === 'Escape' && !saving) { e.preventDefault(); dialog.current?.close(); return; }
        trapTab(e);
      }}
      onCancel={e => { if (saving) e.preventDefault(); }}
      onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget && !saving) e.currentTarget.close(); }}
    >
      <form onSubmit={submit}>
        <div className="sheet-head">
          <h2 id="app-dialog-title">{editing ? uiText("Edit local app") : uiText("Add local app")}</h2>
          <button type="button" className="icon-button" aria-label={uiText("Close")} disabled={saving} onClick={() => dialog.current?.close()}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="sheet-body">
          {!editing && (
            <div className="field">
              <span>{uiText("Quick presets")}</span>
              <div className="app-dialog-presets">
                {PRESETS.map(p => (
                  <button
                    key={p.name}
                    type="button"
                    className="app-preset-chip"
                    onClick={() => {
                      setName(p.name);
                      setUrl(p.url);
                      setIcon(p.icon);
                      setCommand(p.command ?? '');
                      setDescription(p.description);
                    }}
                  >
                    <Icon name={p.icon} size={12} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="field">
            <label htmlFor="local-app-name">{uiText("App name")}</label>
            <input
              id="local-app-name"
              ref={nameRef}
              placeholder={uiText("e.g. TensorBoard")}
              value={name}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              onChange={e => setName(e.target.value)}
            />
          </div>

          <div className="field">
            <span>{uiText("Icon")}</span>
            <div className="app-icon-row" role="radiogroup" aria-label={uiText("App icon")}>
              {ICON_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={icon === opt.id}
                  aria-label={opt.label}
                  className={'app-icon-choice' + (icon === opt.id ? ' active' : '')}
                  onClick={() => setIcon(opt.id)}
                >
                  <Icon name={opt.id} size={16} />
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="local-app-url">{uiText("Local URL")}</label>
            <input
              id="local-app-url"
              placeholder="http://127.0.0.1:6006"
              value={url}
              autoComplete="off"
              spellCheck={false}
              onChange={e => setUrl(e.target.value)}
            />
            <p className="field-hint">{uiText("Loopback http:// address on this machine (remote services work via SSH or Hoploom port forwarding).")}</p>
          </div>

          <div className="field">
            <label htmlFor="local-app-cmd">{uiText("Launch command (optional)")}</label>
            <input
              id="local-app-cmd"
              placeholder="tensorboard --logdir . --port 6006"
              value={command}
              autoComplete="off"
              spellCheck={false}
              onChange={e => setCommand(e.target.value)}
            />
            <p className="field-hint">{uiText("Leave blank to connect to an already-running server, or enter a command for Rho to start on demand in this project.")}</p>
          </div>

          <div className="field">
            <label htmlFor="local-app-desc">{uiText("Description (optional)")}</label>
            <input
              id="local-app-desc"
              placeholder={uiText("Short note shown before opening")}
              value={description}
              maxLength={240}
              onChange={e => setDescription(e.target.value)}
            />
          </div>

          {error && <p className="field-hint project-problem" role="alert">{error}</p>}
        </div>
        <div className="sheet-footer">
          <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>{uiText("Cancel")}</button>
          <ActionButton type="submit" className="primary" loading={saving} loadingLabel={uiText("Saving…")} disabled={!valid || saving}>
            {editing ? uiText("Save") : uiText("Add & open")}
          </ActionButton>
        </div>
      </form>
    </dialog>
  );
}
