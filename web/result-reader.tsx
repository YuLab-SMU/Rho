import { uiText } from './i18n/messages.js';
import { useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { ReviewDialog } from './review-dialog.js';
import { Snapshot } from './snapshot.js';
import { Icon } from './icons.js';
import { fileRef, observations, observed, reviewPath, type Ref } from '../src/recorded-files.js';
import './review.css';

export type ReaderProps = { client: BrowserClient; snapshot: WorkspaceSnapshot; ask?: (ref: Ref) => void };
export function Reader({ selected, snapshot, client, ask, close, onSelect }: ReaderProps & {
  selected: Ref; close: () => void; onSelect?: (ref: Ref) => void;
}) {
  const entry = snapshot.resources.find(item =>
    item.id === selected.id && item.version === selected.version);
  const path = entry ? reviewPath(entry) : uiText("Captured result");
  const choices = onSelect && entry ? observations(snapshot.resources).get(path) ?? [] : [];
  const [disk, setDisk] = useState<Ref | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [showDisk, setShowDisk] = useState(false);
  const [checkedAt, setCheckedAt] = useState('');
  const visible = showDisk && disk ? disk : selected;
  const canCheck = entry && ['file', 'table', 'media'].includes(entry.kind) &&
    !path.startsWith('.rho/') && snapshot.catalog.operations.some(operation =>
      operation.method === 'resource.capture' && operation.authorized && operation.state === 'available');
  async function check() {
    setChecking(true);
    setShowDisk(false);
    setError('');
    setDisk(null);
    try {
      // Capture only on intent. This is a new observation of bytes, never a
      // retarget of the question or an inference about the Agent's reply.
      const copy = await client.call('resource.capture', { projectId: snapshot.project.id, path });
      setCheckedAt(new Date().toLocaleTimeString('en'));
      setDisk(fileRef(copy));
    } catch (e) {
      setError(e instanceof Error ? e.message : uiText("Could not read this file."));
    } finally {
      setChecking(false);
    }
  }
  return (
    <ReviewDialog label={uiText("Captured result")} onClose={close}>
      <div className="reader-head">
        <h2>{path}</h2>
        <button onClick={close} aria-label={uiText("Close captured result")}><Icon name="close" /></button>
      </div>
      {onSelect && choices.length > 1 && choices.some(item => item.id === selected.id) && !showDisk &&
        <label className="reader-versions">{uiText("Recorded version")}
          <select disabled={checking} value={selected.id} onChange={event => {
            const next = choices.find(item => item.id === event.target.value);
            if (!next) return;
            setError('');
            setDisk(null);
            onSelect(fileRef(next));
          }}>
            {choices.map(item => <option key={item.id} value={item.id}>
              {new Date(observed(item)).toLocaleString('en')} · {item.version.slice(0, 12)}
            </option>)}
          </select>
        </label>}
      {canCheck && <div className="disk-check">
        <button disabled={checking} onClick={() => void check()}>
          {checking ? uiText("Checking…") : uiText("Check against disk")}
        </button>
        {error ? <span role="alert">{uiText("Check incomplete.")} {error}</span> :
          disk ? <span role="status">
            {disk.version === selected.version
              ? (uiText("File matched this version at") + " ") + checkedAt + '.'
              : <>{uiText("Files differed at")} {checkedAt}. <button onClick={() => setShowDisk(!showDisk)}>
                {showDisk ? uiText("View recorded copy") : uiText("View disk copy")}
              </button></>}
          </span> : <span>{uiText("Checking keeps a copy of the file on disk.")}</span>}
      </div>}
      <Snapshot key={visible.id + visible.version} client={client}
        projectId={snapshot.project.id} resource={visible} path={path} />
      {ask && entry && <button className="reader-ask" disabled={checking} onClick={() => {
        ask(visible);
        close();
      }}>{uiText("Ask about this version")}</button>}
    </ReviewDialog>
  );
}
