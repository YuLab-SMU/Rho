import { presentationText } from '@rho-workspace/plugin-contracts/ui-language';
import { uiText } from './i18n/messages.js';
import { createPortal } from 'react-dom';
import type { BrowserClient } from '../src/browser.js';
import { useResourceText, type TextVersion } from './table-text.js';
import './table-inline-text.css';

function shortReason(code: string | undefined, message: string): string {
  switch (code) {
    case 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH':
    case 'CSV_RECORD_INCONSISTENT_COLUMNS':
      return uiText("Rows have different numbers of fields");
    case 'CSV_QUOTE_NOT_CLOSED':
    case 'CSV_INVALID_CLOSING_QUOTE':
    case 'INVALID_OPENING_QUOTE':
    case 'CSV_NON_TRIMABLE_CHAR_AFTER_CLOSING_QUOTE':
      return uiText("Inconsistent quoting");
    case 'CSV_MAX_RECORD_SIZE':
      return uiText("A row exceeds the record byte limit");
    default:
      return presentationText(message);
  }
}

// Automatic inline read-only text view when a table file cannot be parsed as a
// strict rectangular grid, keeping the file readable in place instead of a blank error.
export function InlineTableText({ client, projectId, path, resource, code, problem, active = true, headerTarget, onRetryTable }: {
  client: BrowserClient;
  projectId: string;
  path: string;
  resource: TextVersion;
  code?: string;
  problem: string;
  active?: boolean;
  headerTarget?: HTMLElement | null;
  onRetryTable: () => void;
}) {
  const { ref, page, error, offset, prev, next } = useResourceText(client, projectId, path, resource);
  const lead = <span className="table-text-inline-reason" role="status" data-toolbar-lead="">{uiText("Showing as text")} · {shortReason(code, problem)}</span>;
  const actions = <>
    {ref && <span className="table-text-inline-ver">{uiText("Read only")} · {ref.version.slice(0, 10)}</span>}
    <button type="button" className="rho-view-notes-btn" onClick={onRetryTable}>{uiText("Retry table")}</button>
  </>;
  return <div className="table-text-inline" data-rho-view-state={error ? 'error' : page ? 'ready' : 'loading'}>
    {headerTarget ? (active ? createPortal(<>{lead}{actions}</>, headerTarget, 'table-inline-text-' + resource.id) : null) : <div className="table-text-inline-bar">
      {lead}
      {actions}
    </div>}
    {error
      ? <p role="alert" style={{ padding: '12px 14px', margin: 0 }}>{presentationText(error)}</p>
      : page
        ? page.end
          ? <pre key={offset} tabIndex={0}>{page.text}</pre>
          : <p style={{ padding: '12px 14px', margin: 0 }}>{uiText("This file is empty.")}</p>
        : <p style={{ padding: '12px 14px', margin: 0 }}>{uiText("Reading text…")}</p>}
    {(offset || page?.more) ? <footer>
      <button className="small-button" disabled={!offset} onClick={prev}>{uiText("Previous")}</button>
      <span>{page && (uiText("Bytes") + " ") + (page.start + 1).toLocaleString() + '–' + page.end.toLocaleString()}</span>
      <button className="small-button" disabled={!page?.more} onClick={next}>{uiText("Next")}</button>
    </footer> : null}
  </div>;
}
