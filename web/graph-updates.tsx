import { uiText } from './i18n/messages.js';
import { useEffect, useRef } from 'react';
import type { GraphUpdate } from '../src/graph-updates.js';
import { leadAnswerExcerpt } from '../src/answer-board.js';
import { plainText } from '../src/notes-meaning.js';
import { AgentMarkdown } from './markdown.js';
import { clock } from './timeline-kinds.js';
import { fileIcon } from './graph-text.js';
import { kindOf } from './sources.js';
import { Icon, type IconName } from './icons.js';
import { useInspectorLayout } from './graph-inspector.js';
import type { WorkLayers } from '../src/work-layers.js';

function updateIcon(kind: GraphUpdate['kind']): IconName {
  if (kind === 'Question') return 'question';
  if (kind === 'Update' || kind === 'Reply') return 'chat';
  return 'info';
}

function updateTone(kind: GraphUpdate['kind']): string {
  if (kind === 'Question') return 'question';
  if (kind === 'Update' || kind === 'Reply') return 'accent';
  return 'bad';
}

// Unified contextual reader for Replay and live streaming updates.
// Renders inside the floating right-hand Inspector slot beside the active trajectory node so
// the person reads full, untruncated updates without looking away from the canvas.
export function ReplayUpdateInspector({ updates, index, live, layers, onJump, onReveal, onAgent, onClose }: {
  updates: GraphUpdate[];
  index: number;
  live: boolean;
  layers: WorkLayers;
  onJump: (update: GraphUpdate | null) => void;
  onReveal: (id: string) => void;
  onAgent: (conversationId?: string) => void;
  onClose: () => void;
}) {
  const u = updates[index];
  const bodyRef = useRef<HTMLDivElement>(null);
  const { wide, resizing, style, onResizeStart, resetWidth, toggleWide } = useInspectorLayout();
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = live && u?.kind === 'Update' ? el.scrollHeight : 0;
  }, [u?.id, live, u?.text]);

  if (!u) return null;
  const isMessage = u.kind === 'Update' || u.kind === 'Reply';
  const isError = !isMessage && u.kind !== 'Question';
  const node = layers.nodes.get(u.id);
  const convId = node?.conversationId && !node.conversationId.startsWith('terminal:') && !node.conversationId.startsWith('console:') && !node.conversationId.startsWith('notebook:')
    ? node.conversationId
    : undefined;
  const sessionName = (item: GraphUpdate) => {
    const ask = layers.nodes.get('a:' + item.turn);
    return ask?.said || ask?.title;
  };
  const heading = sessionName(u) || (u.kind === 'Question' ? uiText("You asked") : u.agent);

  const renderFiles = (title: string, paths: string[]) => paths.length > 0 && (
    <section>
      <h3 className="caption">{title}</h3>
      <ul className="graph-relations lg-file-list">
        {paths.map(path => {
          const cat = layers.artifacts.get(path)?.category ?? kindOf(path);
          const name = path.split('/').at(-1) ?? path;
          const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
          return (
            <li key={path}>
              <button type="button" className="graph-link" title={path} onClick={() => onReveal(u.line + '|' + path)}>
                <Icon name={fileIcon(cat)} size={14} />
                <span>{name}</span>
              </button>
              {dir && <small>{dir}</small>}
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <aside
      className={'graph-inspector replay-reader' + (wide ? ' wide' : '') + (resizing ? ' resizing' : '') + (isError ? ' is-error' : '')}
      style={style}
      aria-label={uiText("Conversation updates")}
    >
      {!wide && (
        <div
          className="gi-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label={uiText("Resize details panel")}
          title={uiText("Drag to resize (double-click to reset)")}
          onPointerDown={onResizeStart}
          onDoubleClick={resetWidth}
        />
      )}
      <div className={'gr-replay-strip' + (live ? ' live' : '') + (isError ? ' bad' : '')}>
        <span className="gr-replay-badge">
          {live && <span className="pulse-dot" aria-hidden="true" />}
          <span>{live ? uiText("Live update") : uiText("Replay")}</span>
        </span>
        <time>{clock(u.at, true)}</time>
        {updates.length > 1 && (
          <label className="gr-jump-select" title={uiText("Jump to any conversation update")}>
            <span>{index + 1} / {updates.length}</span>
            <Icon name="chevron" size={11} />
            <select aria-label={uiText("Jump to update")} value={index} onChange={e => onJump(updates[Number(e.target.value)] ?? null)}>
              {updates.map((item, i) => (
                <option key={item.id} value={i}>
                  {i + 1}. {clock(item.at, true)} · {sessionName(item)?.slice(0, 42)} · {uiText(item.kind)} · {plainText(leadAnswerExcerpt(item.text).excerpt.slice(0, 140)).slice(0, 80)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <header className="graph-inspector-head">
        <span className={'graph-node-icon tone-' + updateTone(u.kind)}>
          <Icon name={updateIcon(u.kind)} size={16} stroke={1.8} />
        </span>
        <div>
          <small>{u.kind === 'Question' ? uiText("Prompt") : `${u.agent} · ${uiText(u.kind)}`}</small>
          <h2 title={heading}>{heading}</h2>
        </div>
        <div className="gi-head-actions">
          <button type="button" className="icon-button" aria-pressed={wide} aria-label={wide ? uiText("Normal width") : uiText("Wide view")} title={wide ? uiText("Normal width") : uiText("Wide view")} onClick={toggleWide}>
            <Icon name={wide ? 'collapse' : 'expand'} size={14} />
          </button>
          <button type="button" className="icon-button" aria-label={uiText("Close reader")} title={uiText("Hide details panel")} onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </div>
      </header>
      <div ref={bodyRef} className="graph-inspector-body">
        <section className="graph-said">
          {isMessage ? (
            <div className="graph-answer full">
              <AgentMarkdown text={u.text} streaming={live && u.kind === 'Update'} />
            </div>
          ) : u.kind === 'Question' ? (
            <p className="graph-question">{u.text}</p>
          ) : (
            <pre className="graph-output full">{u.text}</pre>
          )}
        </section>
        {renderFiles(uiText("Mentioned in this message"), u.mentioned)}
        {renderFiles(uiText("Changed in this interval"), u.changed)}
        <div className="graph-actions">
          <button type="button" onClick={() => onReveal(u.id)}>
            <Icon name="list" size={14} />
            <span>{uiText("Step record")}</span>
          </button>
          {convId && (
            <button type="button" onClick={() => onAgent(convId)}>
              <Icon name="prompt" size={14} />
              <span>{uiText("Conversation")}</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
