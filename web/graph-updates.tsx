import { uiText } from './i18n/messages.js';
import { useLayoutEffect, useRef, useState } from 'react';
import type { GraphUpdate } from '../src/graph-updates.js';
import { plainText } from '../src/notes-meaning.js';
import { AgentMarkdown } from './markdown.js';
import { clock } from './timeline-kinds.js';
import { Icon } from './icons.js';

export function UpdateStrip({ updates, index, live, allActions, onActions, onJump, onReveal }: {
  updates: GraphUpdate[]; index: number; live: boolean; allActions: boolean;
  onActions: (all: boolean) => void; onJump: (update: GraphUpdate | null) => void; onReveal: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const u = updates[index];
  const excerpt = useRef<HTMLSpanElement>(null);
  const more = expanded === u?.id;
  useLayoutEffect(() => {
    const el = excerpt.current;
    if (el) el.scrollTop = !more && live && u?.kind === 'Update' ? el.scrollHeight : 0;
  }, [live, u?.id, u?.text, more]);
  if (!u) return null;
  const message = u.kind === 'Update' || u.kind === 'Reply';
  // A reply may continue with headings, links and long code blocks.
  // Keep the opening paragraph intact. During streaming show the newest lines.
  const preview = !message ? u.text : live && u.kind === 'Update'
    ? plainText(u.text.slice(-1600))
    : plainText(u.text.trimStart().slice(0, 1600).split(/\n\s*\n/, 1)[0].replace(/^#{1,6}\s+/, ''));
  const files = (label: string, paths: string[]) => !!paths.length && <div className="gu-files">
    <span>{label}</span>
    {paths.map(path => <button type="button" key={path} title={path} onClick={() => onReveal(u.line + '|' + path)}>{path}</button>)}
  </div>;
  return <section className="graph-updates" aria-label={uiText("Conversation updates")}>
    <div className="gu-bar">
      <strong>{live && <span className="pulse-dot" aria-hidden="true" />}{u.kind === 'Question' ? uiText("Question") : u.agent + ' · ' + u.kind}</strong>
      <time>{clock(u.at, true)}</time>
      <div className="gu-controls">
        <button type="button" className="icon-button" aria-label={uiText("Previous update")} disabled={!index} onClick={() => onJump(updates[index - 1])}><Icon name="back" size={14}/></button>
        <label>{index + 1} / {updates.length}<Icon name="chevron" size={12}/>
          <select aria-label={uiText("Jump to update")} value={index} onChange={e => onJump(updates[Number(e.target.value)])}>
            {updates.map((p, i) => <option key={p.id} value={i}>{clock(p.at, true)} · {p.kind} · {plainText(p.text.slice(0, 140)).slice(0, 90)}</option>)}
          </select>
        </label>
        <button type="button" className="icon-button" aria-label={uiText("Next update")} disabled={index + 1 === updates.length} onClick={() => onJump(updates[index + 1])}><Icon name="chevron" size={14}/></button>
      </div>
      <select aria-label={uiText("Replay detail")} value={allActions ? 'actions' : 'updates'} onChange={e => onActions(e.target.value === 'actions')}>
        <option value="updates">{uiText("Play updates")}</option>
        <option value="actions">{uiText("All actions")}</option>
      </select>
    </div>
    <button className="gu-text" aria-expanded={more} onClick={() => setExpanded(more ? null : u.id)}>
      <span ref={excerpt}>{more ? uiText("Show less") : preview || u.text}</span><Icon name="chevron" size={14}/>
    </button>
    {more && (message ? <AgentMarkdown text={u.text} streaming={false} /> : <div className="gu-verbatim">{u.text}</div>)}
    {(more || !!u.changed.length || !!u.mentioned.length) && <div className="gu-context">
      <button type="button" className="text-button" onClick={() => onReveal(u.id)}>{uiText("Show step")}</button>
      {u.mentioned.length === 1 && !more && <button type="button" className="gu-mention" title={u.mentioned[0]} onClick={() => onReveal(u.line + '|' + u.mentioned[0])}>{u.mentioned[0]}</button>}
      {u.mentioned.length > 1 && <button type="button" onClick={() => setExpanded(more ? null : u.id)}>{u.mentioned.length} {uiText("mentioned")}</button>}
      {!!u.changed.length && <button type="button" onClick={() => setExpanded(more ? null : u.id)}>{u.changed.length} {u.mentioned.length ? (u.changed.length === 1 ? uiText("other change") : uiText("other changes")) : uiText("changed since last update")}</button>}
    </div>}
    {more && <>{files(uiText("Mentioned in this message"), u.mentioned)}{files(uiText("Changes during this interval"), u.changed)}</>}
  </section>;
}
