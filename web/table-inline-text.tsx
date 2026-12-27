import { presentationText } from '@rho-workspace/plugin-contracts/ui-language';
import type { TableLoadErrorInfo } from '@rho-workspace/plugin-tables/ui';
import { uiText } from './i18n/messages.js';
import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserClient } from '../src/browser.js';
import { AnchoredPopover } from './ui/index.js';
import { useResourceText, type TextVersion } from './table-text.js';
import './table-inline-text.css';

function describeIssue(issue: TableLoadErrorInfo): string {
  if (issue.line && issue.expectedFields !== undefined && issue.actualFields !== undefined) {
    return uiText("Line {0} has {1} fields (expected {2})", issue.line, issue.actualFields, issue.expectedFields);
  }
  let base: string;
  switch (issue.code) {
    case 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH':
    case 'CSV_RECORD_INCONSISTENT_COLUMNS':
      base = uiText("Rows have different numbers of fields");
      break;
    case 'CSV_QUOTE_NOT_CLOSED':
    case 'CSV_INVALID_CLOSING_QUOTE':
    case 'INVALID_OPENING_QUOTE':
    case 'CSV_NON_TRIMABLE_CHAR_AFTER_CLOSING_QUOTE':
      base = uiText("Inconsistent quoting");
      break;
    case 'CSV_MAX_RECORD_SIZE':
      base = uiText("A row exceeds the record byte limit");
      break;
    default:
      base = presentationText(issue.message);
  }
  return issue.line ? uiText("Line {0}: {1}", issue.line, base) : base;
}

// Calm inline line-numbered text view when a table file cannot be parsed as a
// strict grid. Keeps the file immediately readable while offering pull-based
// parse diagnostics and direct line navigation on demand.
export function InlineTableText({ client, projectId, path, resource, issue, active = true, headerTarget, onRetryTable }: {
  client: BrowserClient;
  projectId: string;
  path: string;
  resource: TextVersion;
  issue: TableLoadErrorInfo;
  active?: boolean;
  headerTarget?: HTMLElement | null;
  onRetryTable: () => void;
}) {
  const { ref, page, error, offset, prev, next } = useResourceText(client, projectId, path, resource);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsBtnRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const lines = useMemo(() => {
    if (!page?.text) return [] as string[];
    const parts = page.text.split(/\r\n|\n|\r/);
    if (parts.length > 1 && parts.at(-1) === '') parts.pop();
    return parts;
  }, [page?.text]);

  const jumpToIssueLine = () => {
    if (!issue.line || !bodyRef.current) return;
    const row = bodyRef.current.querySelector<HTMLElement>(`[data-line="${issue.line}"]`);
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setDetailsOpen(false);
  };

  const lead = <span className="table-text-inline-reason" role="status" data-toolbar-lead="">{uiText("Text view")}</span>;
  const actions = <>
    <button
      ref={detailsBtnRef}
      type="button"
      className={'rho-view-notes-btn' + (detailsOpen ? ' open has-open' : '')}
      aria-haspopup="dialog"
      aria-expanded={detailsOpen}
      onClick={() => setDetailsOpen(v => !v)}
    >
      <span className="table-note-dot" aria-hidden="true" />
      <span>{uiText("Parse details")}</span>
    </button>
    <button type="button" className="rho-view-notes-btn" onClick={onRetryTable}>{uiText("Retry table")}</button>
  </>;

  const showLineNumbers = offset === 0;
  return <div className="table-text-inline" data-rho-view-state={error ? 'error' : page ? 'ready' : 'loading'}>
    {headerTarget ? (active ? createPortal(<>{lead}{actions}</>, headerTarget, 'table-inline-text-' + resource.id) : null) : <div className="table-text-inline-bar">
      {lead}
      {actions}
    </div>}
    <AnchoredPopover
      open={detailsOpen}
      anchor={detailsBtnRef.current}
      placement="bottom-end"
      role="dialog"
      label={uiText("Parse details")}
      className="rho-view-notes-pop table-note-pop"
      onClose={() => setDetailsOpen(false)}
    >
      <div className="rho-view-notes-pop-head">
        <strong>{uiText("Parse details")}</strong>
        <span>{path.split('/').at(-1) ?? path}</span>
      </div>
      <p className="table-note-summary">{describeIssue(issue)}</p>
      <dl className="table-note-facts">
        <dt>{uiText("File")}</dt><dd>{path}</dd>
        {issue.code && <><dt>{uiText("Error code")}</dt><dd>{issue.code}</dd></>}
        {ref && <><dt>{uiText("Version")}</dt><dd>{ref.version.slice(0, 12)}</dd></>}
      </dl>
      <div className="table-note-actions">
        {showLineNumbers && issue.line && issue.line <= lines.length && (
          <button type="button" className="small-button" onClick={jumpToIssueLine}>{uiText("Jump to line {0}", issue.line)}</button>
        )}
        <button type="button" className="small-button" onClick={() => { setDetailsOpen(false); onRetryTable(); }}>{uiText("Retry table")}</button>
      </div>
    </AnchoredPopover>
    {error
      ? <p role="alert" style={{ padding: '12px 14px', margin: 0 }}>{presentationText(error)}</p>
      : page
        ? page.end
          ? <div ref={bodyRef} className="table-text-lines" tabIndex={0}>
              {lines.map((line, idx) => {
                const lineNo = showLineNumbers ? idx + 1 : null;
                const marked = lineNo !== null && issue.line === lineNo;
                return <div key={idx} className={'table-text-line' + (marked ? ' marked' : '')} data-line={lineNo ?? undefined}>
                  {showLineNumbers && <span className="table-text-ln" aria-hidden="true">{lineNo}</span>}
                  <span className="table-text-code">{line || '\u00a0'}</span>
                </div>;
              })}
            </div>
          : <p style={{ padding: '12px 14px', margin: 0 }}>{uiText("This file is empty.")}</p>
        : <p style={{ padding: '12px 14px', margin: 0 }}>{uiText("Reading text…")}</p>}
    {(offset || page?.more) ? <footer>
      <button className="small-button" disabled={!offset} onClick={prev}>{uiText("Previous")}</button>
      <span>{page && (uiText("Bytes") + " ") + (page.start + 1).toLocaleString() + '–' + page.end.toLocaleString()}</span>
      <button className="small-button" disabled={!page?.more} onClick={next}>{uiText("Next")}</button>
    </footer> : null}
  </div>;
}
