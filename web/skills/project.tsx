import { getLanguage } from '../i18n/index.js';
import { uiText } from '../i18n/messages.js';
import { refreshKey } from '../../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient, WorkspaceSnapshot } from '../../src/browser.js';
import type { RhoOutput } from '../../src/contracts/contract.generated.js';
import { when } from '../home.js';
import { Icon } from '../icons.js';
import { AgentMarkdown } from '../markdown.js';
import { askCell } from '@rho-workspace/plugin-kernel/ui-light';
import { didWhat, failure, headline, skillPath, skillTitle, type Author } from '../skills-work.js';
import { ActionButton, AnchoredPopover, easings } from '../ui/index.js';
import { buildSkillTree, buildStarterPrompts, downloadSkillMarkdown, SkillIconBadge, type SkillFileEntry } from '../skill-visuals.js';
import { type Summary, SkillFileTree, skillStatus, Twisty, withoutTitle } from './shared.js';

type Read = RhoOutput<'skills.read'>;
type Change = Read['changes'][number];
type Evidence = Change['evidence'][number];
type Diff = Change['diff'];

export const skillsPageLimits = { changes: 20 };

const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function ProjectSkillWorkbench({
  client,
  snapshot,
  name,
  summary,
  initialMode,
  author,
  onBack,
  onPath,
  onConversation,
  onNotebook,
  onChanged,
  onUseSkill,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  name: string;
  summary: Summary;
  initialMode: 'overview' | 'edit';
  author: (by: string) => Author;
  onBack: () => void;
  onPath: (path: string) => void;
  onConversation: (id: string) => void;
  onNotebook: () => void;
  onChanged: () => void;
  onUseSkill?: (name: string) => void;
}) {
  const projectId = snapshot.project.id;
  const [mode, setMode] = useState<'overview' | 'edit'>(initialMode);
  const [read, setRead] = useState<Read | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [undoProblem, setUndoProblem] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewProblem, setReviewProblem] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);

  const again = () => client.call('skills.read', { projectId, name, limit: skillsPageLimits.changes }).then(
    value => { setRead(value); setProblem(''); },
    error => setProblem(failure(error)),
  );
  useEffect(() => { setReviewProblem(''); void again(); }, [client, projectId, name, refreshKey(snapshot, 'skills.changed', 'external')]);

  const [newest, ...earlier] = read?.changes ?? [];
  const undoable = !!newest && newest.kind !== 'outside' && newest.kind !== 'reviewed' && !newest.undoneBy && !read?.outside;
  const canReview = snapshot.catalog.operations.some(o => o.method === 'skills.review' && o.authorized);
  const canEdit = snapshot.catalog.operations.some(o => o.method === 'skills.change' && o.authorized);
  const desc = read?.skill?.description ?? summary.description;
  const prompts = useMemo(() => buildStarterPrompts(name, desc, read?.skill?.body), [name, desc, read?.skill?.body]);

  async function undo(change: Change) {
    setBusy(true); setUndoProblem('');
    try { await client.call('skills.undo', { projectId, name, change: change.id, changeId: 'undo-' + change.id + '-' + Date.now().toString(36) }); onChanged(); await again(); }
    catch (error) { setUndoProblem(failure(error)); }
    finally { setBusy(false); }
  }
  async function markReviewed(expectedVersion: string) {
    setReviewing(true); setReviewProblem('');
    try { await client.call('skills.review', { projectId, name, expectedVersion, changeId: 'review-' + expectedVersion.slice(0, 12) + '-' + Date.now().toString(36), reason: uiText("Reviewed and acknowledged") }); onChanged(); await again(); }
    catch (error) { setReviewProblem(failure(error)); }
    finally { setReviewing(false); }
  }
  async function removeSkill() {
    if (!read?.skill) return;
    setBusy(true); setUndoProblem('');
    try {
      await client.call('skills.change', {
        projectId,
        name,
        remove: true,
        reason: 'Removed from Skills workbench',
        expectedVersion: read.skill.version,
        changeId: 'remove-' + name + '-' + Date.now().toString(36),
      });
      onChanged();
      await again();
    } catch (error) { setUndoProblem(failure(error)); }
    finally { setBusy(false); }
  }

  if (mode === 'edit' && read?.skill) {
    return (
      <ProjectSkillEditor
        client={client}
        projectId={projectId}
        initial={{
          name,
          description: read.skill.description,
          body: read.skill.body,
          version: read.skill.version,
        }}
        onBack={() => setMode('overview')}
        onSaved={() => {
          onChanged();
          void again();
          setMode('overview');
        }}
      />
    );
  }

  const who = (change: Change) => {
    const a = author(change.by);
    const label = didWhat(change, a.name);
    return a.conversationId ? <button className="text-button skills-who" onClick={() => onConversation(a.conversationId!)} title={uiText("Open the conversation")}>{label}</button> : label;
  };
  const conversations = new Set((snapshot.conversations ?? []).map(c => c.conversationId));
  const evidence = (e: Evidence) => <EvidenceChip key={e.kind + e.ref} evidence={e} known={conversations.has(e.ref)} onPath={onPath} onConversation={onConversation} onNotebook={onNotebook} />;
  const status = read?.skill ? skillStatus(!!read.outside, newest ?? null) : null;
  const agentActiveUnreviewed = status?.tone === 'agent' && !!newest;
  return (
    <motion.article
      className="skills-detail sw-detail-shell"
      aria-labelledby="skill-title"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: easings.outExpo }}
    >
      <div className="sw-detail-bar">
        <button type="button" className="sw-back-btn" onClick={onBack}>
          <Icon name="back" size={15} />
          <span>{uiText("Back")}</span>
        </button>

        {read?.skill && canEdit && (
          <div className="sw-mode-seg" role="group" aria-label={uiText("Project skill mode")}>
            <button type="button" aria-pressed={mode === 'overview'} onClick={() => setMode('overview')}>{getLanguage().t.overview}</button>
            <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>{uiText("Edit")}</button>
          </div>
        )}

        <div className="sw-detail-actions">
          <button
            ref={moreRef}
            type="button"
            className="icon-button"
            aria-label={uiText("More skill actions")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(v => !v)}
          >
            <Icon name="more-horizontal" size={15} />
          </button>
          <AnchoredPopover
            open={menuOpen}
            anchor={moreRef.current}
            placement="bottom-end"
            sideOffset={6}
            onClose={() => setMenuOpen(false)}
            className="sw-filter-pop"
            role="menu"
            label={uiText("Project skill actions")}
          >
            <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); void navigator.clipboard?.writeText(`/${name}`); }}>
              <span><Icon name="copy" size={13} />{uiText("Copy")} <code>/{name}</code></span>
            </button>
            {read?.skill && (
              <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); onPath(skillPath(name)); }}>
                <span><Icon name="document" size={13} />{uiText("Open in Studio editor")}</span>
              </button>
            )}
            {read?.skill && (
              <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); downloadSkillMarkdown(name, `---\nname: ${name}\ndescription: ${JSON.stringify(read.skill!.description)}\n---\n\n${read.skill!.body}`); }}>
                <span><Icon name="download" size={13} />{uiText("Download SKILL.md")}</span>
              </button>
            )}
            {read?.skill && canEdit && (
              <>
                <div className="sw-pop-divider" />
                <button type="button" role="menuitem" className="sw-pop-item danger" onClick={() => { setMenuOpen(false); void removeSkill(); }}>
                  <span><Icon name="trash" size={13} />{uiText("Remove skill")}</span>
                </button>
              </>
            )}
          </AnchoredPopover>
          {read?.skill && onUseSkill && (
            <button type="button" className="primary sw-cta-pill" title={uiText("Insert into Agent composer without sending")} onClick={() => onUseSkill(name)}>
              <Icon name="chat" size={14} />
              <span>{uiText("Use in chat")}</span>
            </button>
          )}
        </div>
      </div>

      <div className="sw-overview">
        <header className="sw-hero">
          <div className="sw-hero-id">
            <SkillIconBadge name={name} description={desc} layer="project" size="lg" />
            <div className="sw-hero-copy">
              <h2 id="skill-title">{skillTitle(name)}</h2>
              <p className="sw-hero-sub">{uiText("Project skill ·")} {skillPath(name)}{status ? ` · ${status.label}` : ''}</p>
            </div>
          </div>
        </header>

        {problem && <div className="inline-error" role="alert"><p>{problem}</p><button onClick={() => void again()}>{getLanguage().t.tryAgain}</button></div>}
        {!read && !problem && <p className="quiet-empty" role="status">{uiText("Reading")} {skillTitle(name)}…</p>}
        {summary.problem && <p className="skills-note" role="status">{summary.problem}</p>}

        {read?.outside && (read.outside.since === null && !newest
          ? <div className="skills-banner tone-outside" role="status"><Icon name="info" size={14} /><span>{uiText("This version was written outside Rho and has no recorded review.")}</span>
            {read.skill && canReview && <ActionButton className="small-button skills-review-btn" loading={reviewing} loadingLabel={uiText("Saving…")} onClick={() => void markReviewed(read.skill!.version)}>{uiText("Mark reviewed")}</ActionButton>}</div>
          : <section className="skills-change outside" aria-label={uiText("Changed outside Rho")}>
            <p className="skills-change-reason">{uiText("Changed outside Rho since the last recorded change")}</p>
            <p className="skills-change-meta"><Counts added={read.outside.added} removed={read.outside.removed} /> {uiText("· Active for Agents now without a recorded review")}</p>
            <DiffLines diff={read.outside.diff} />
            {read.skill && canReview && <div className="skills-change-actions"><ActionButton className="small-button" loading={reviewing} loadingLabel={uiText("Saving…")} onClick={() => void markReviewed(read.skill!.version)}>{uiText("Mark reviewed")}</ActionButton></div>}
          </section>)}

        {agentActiveUnreviewed && <div className="skills-banner tone-agent" role="status"><Icon name="info" size={14} /><span>{uiText("Last updated by")} {author(newest.by).name} {uiText("and active for future sessions.")}</span>
          {read?.skill && canReview && <ActionButton className="small-button skills-review-btn" loading={reviewing} loadingLabel={uiText("Saving…")} onClick={() => void markReviewed(read.skill!.version)}>{uiText("Mark reviewed")}</ActionButton>}</div>}
        {reviewProblem && <p className="inline-error" role="alert">{reviewProblem}</p>}

        {read?.skill && onUseSkill && (
          <div className="sw-showcase" aria-label={uiText("Try this skill")}>
            {prompts.map(prompt => (
              <button key={prompt} type="button" className="sw-prompt-pill" onClick={() => onUseSkill(name)}>
                <SkillIconBadge name={name} description={desc} layer="project" size="xs" />
                <span className="sw-prompt-skill">{name}</span>
                <span className="sw-prompt-text">{prompt}</span>
                <span className="sw-prompt-go" aria-hidden="true"><Icon name="chevron" size={12} /></span>
              </button>
            ))}
          </div>
        )}

        {desc && <p className="sw-lead-desc">{desc}</p>}

        {read?.skill ? (
          <section className="sw-block" aria-labelledby="skills-text-title">
            <div className="sw-block-head">
              <h3 id="skills-text-title">{uiText("Instructions")}</h3>
              {canEdit && <button type="button" className="text-button" onClick={() => setMode('edit')}>{uiText("Edit SKILL.md")}</button>}
            </div>
            <div className="skills-md"><AgentMarkdown text={withoutTitle(read.skill.body, name)} streaming={false} /></div>
          </section>
        ) : read && <p className="skills-note">{uiText("This skill was removed. Its change history is retained below.")}</p>}

        {(newest || earlier.length > 0) && (
          <section className="sw-block" aria-label={uiText("Change history")}>
            <div className="sw-block-head"><h3>{uiText("Change history")}</h3></div>
            {newest && (
              <section className={'skills-change newest' + (newest.undoneBy ? ' undone' : '')} aria-label={uiText("Newest change")}>
                <p className="skills-change-reason">{headline(newest)}</p>
                <p className="skills-change-meta">{who(newest)} · {when(newest.at).text} · <Counts added={newest.added} removed={newest.removed} /></p>
                {newest.evidence.length > 0 && <div className="skills-evidence">{newest.evidence.map(evidence)}</div>}
                <ChangeDiff change={newest} />
                {(undoable || undoProblem) && (
                  <div className="skills-change-actions">
                    {undoable && <ActionButton loading={busy} loadingLabel={uiText("Undoing…")} onClick={() => void undo(newest)}>{newest.kind === 'removed' ? uiText("Bring it back") : newest.kind === 'undone' ? uiText("Put the change back") : uiText("Undo this change")}</ActionButton>}
                    {undoProblem && <p role="alert">{undoProblem}</p>}
                  </div>
                )}
              </section>
            )}
            {earlier.length > 0 && (
              <div className="skills-history">
                <ol>{earlier.map(change => <li key={change.id} className={change.undoneBy ? 'undone' : undefined}>
                  <details>
                    <summary>
                      <Twisty />
                      <span className="skills-history-reason">{headline(change)}</span>
                      <small>{didWhat(change, author(change.by).name)} · {when(change.at).text}{change.undoneBy ? ' · undone' : ''}</small>
                      <Counts added={change.added} removed={change.removed} />
                    </summary>
                    {change.evidence.length > 0 && <div className="skills-evidence">{change.evidence.map(evidence)}</div>}
                    <ChangeDiff change={change} />
                  </details>
                </li>)}</ol>
                {(read?.omitted ?? 0) > 0 && <p className="quiet-empty">{read!.omitted} {uiText("older")} {read!.omitted === 1 ? 'change' : 'changes'} {uiText("kept")}</p>}
              </div>
            )}
          </section>
        )}

        <section className="sw-block" aria-label={uiText("Skill information")}>
          <div className="sw-block-head"><h3>{uiText("Information")}</h3></div>
          <dl className="sw-info-table">
            <dt>{uiText("Invoke")}</dt>
            <dd className="sw-info-code-list"><code>/{name}</code><code>${name}</code></dd>
            <dt>{getLanguage().t.file}</dt>
            <dd><code>{skillPath(name)}</code></dd>
            {read?.skill && (
              <>
                <dt>{uiText("Version")}</dt>
                <dd><code>{read.skill.version.slice(0, 12)}</code></dd>
              </>
            )}
          </dl>
        </section>
      </div>
    </motion.article>
  );
}

export function ProjectSkillEditor({
  client,
  projectId,
  initial,
  onBack,
  onSaved,
}: {
  client: BrowserClient;
  projectId: string;
  initial: { name: string; description: string; body: string; version: string } | null;
  onBack: () => void;
  onSaved: (name: string) => void;
}) {
  const isNew = initial === null;
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [body, setBody] = useState(initial?.body ?? '# Instructions\n\nDescribe the concrete rules, workflow steps, and checks for this project.\n');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');

  const slug = name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const validName = isNew ? SKILL_SLUG_RE.test(slug) : true;
  const cleanDesc = description.replace(/[\r\n]+/g, ' ').trim();
  const canSave = validName && cleanDesc.length > 0 && cleanDesc.length <= 1024 && !saving;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setProblem('');
    const targetName = isNew ? slug : initial!.name;
    try {
      await client.call('skills.change', {
        projectId,
        name: targetName,
        description: cleanDesc,
        body,
        reason: reason.trim() || (isNew ? 'Created project skill in Skills workbench' : 'Updated project skill in Skills workbench'),
        expectedVersion: isNew ? null : initial!.version,
        changeId: (isNew ? 'create-' : 'edit-') + targetName + '-' + crypto.randomUUID().slice(0, 8),
      });
      onSaved(targetName);
    } catch (error) {
      setProblem(failure(error));
    } finally {
      setSaving(false);
    }
  }

  const fileList: SkillFileEntry[] = [{ path: 'SKILL.md', bytes: new TextEncoder().encode(body).length, kind: 'markdown' }];

  return (
    <motion.article
      className="skills-detail sw-detail-shell"
      aria-labelledby="skills-title"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: easings.outExpo }}
    >
      <div className="sw-detail-bar">
        <button type="button" className="sw-back-btn" onClick={onBack}>
          <Icon name="back" size={15} />
          <span>{uiText("Back")}</span>
        </button>

        <div className="sw-mode-seg" role="group" aria-label={uiText("Editor view")}>
          <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>{uiText("Edit")}</button>
          <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>{uiText("Preview")}</button>
        </div>

        <div className="sw-detail-actions">
          <button
            type="button"
            className="small-button"
            onClick={() => downloadSkillMarkdown(slug || 'skill', `---\nname: ${slug || 'skill'}\ndescription: ${JSON.stringify(cleanDesc)}\n---\n\n${body}`)}
          >
            <Icon name="download" size={13} />
            <span>{uiText("Download")}</span>
          </button>
          <ActionButton className="primary sw-cta-pill" loading={saving} loadingLabel={uiText("Saving…")} disabled={!canSave} onClick={() => void save()}>
            {isNew ? uiText("Create skill") : uiText("Save changes")}
          </ActionButton>
        </div>
      </div>

      {problem && <div className="inline-error" role="alert"><p>{problem}</p></div>}

      <div className="sw-studio">
        <aside className="sw-tree-pane" aria-label={uiText("Skill files")}>
          <div className="sw-tree-head">
            <strong>{getLanguage().t.files}</strong>
            <span>1</span>
          </div>
          <div className="sw-tree-scroll">
            <SkillFileTree nodes={buildSkillTree(fileList)} activePath="SKILL.md" onSelect={() => {}} />
          </div>
        </aside>

        <div className="sw-editor-pane">
          <div className="sw-form-fields">
            <div className="sw-field-row">
              <label htmlFor="sw-edit-name">{uiText("Name")}</label>
              <div className="sw-field-control">
                <input
                  id="sw-edit-name"
                  value={name}
                  readOnly={!isNew}
                  placeholder={uiText("e.g. cohort-qc-rules")}
                  onChange={e => setName(e.target.value)}
                />
                {isNew && (
                  <div className="sw-field-hint">
                    <span>{uiText("Saved as")} <code>.claude/skills/{slug || '<name>'}/SKILL.md</code></span>
                    <span>{!name ? uiText("Lowercase letters, digits & hyphens") : validName ? uiText("Valid slug") : uiText("Use a-z, 0-9, and -")}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="sw-field-row">
              <label htmlFor="sw-edit-desc">{uiText("Description")}</label>
              <div className="sw-field-control">
                <textarea
                  id="sw-edit-desc"
                  rows={2}
                  maxLength={1024}
                  placeholder={uiText("One-line trigger summary: when should Agents apply this skill?")}
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                />
                <div className="sw-field-hint">
                  <span>{uiText("Used by Agents and chat autocomplete to decide when to load this skill")}</span>
                  <span>{cleanDesc.length} / 1024</span>
                </div>
              </div>
            </div>
            <div className="sw-field-row">
              <label htmlFor="sw-edit-reason">{uiText("Change note")}</label>
              <div className="sw-field-control">
                <input
                  id="sw-edit-reason"
                  maxLength={500}
                  placeholder={isNew ? uiText("Why this convention belongs in this project (optional)") : uiText("Briefly summarize what changed (optional)")}
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="sw-editor-content">
            {preview ? (
              <div className="skills-md"><AgentMarkdown text={body} streaming={false} /></div>
            ) : (
              <textarea
                className="sw-body-textarea"
                aria-label={uiText("SKILL.md instructions")}
                value={body}
                onChange={e => setBody(e.target.value)}
              />
            )}
          </div>
        </div>
      </div>
    </motion.article>
  );
}

const Counts = ({ added, removed }: { added: number; removed: number }) => <span className="skills-counts" aria-label={uiText("{0} lines added, {1} removed", added, removed)}><span className="added">+{added}</span> <span className="removed">−{removed}</span></span>;

function ChangeDiff({ change }: { change: Change }) {
  if (change.kind === 'reviewed') return null;
  if (change.before !== null && change.after !== null) return <DiffLines diff={change.diff} />;
  return <details className="skills-removed-text"><summary><Twisty />{change.after === null ? uiText("The text it removed") : uiText("The text it wrote")}</summary><DiffLines diff={change.diff} /></details>;
}

function DiffLines({ diff }: { diff: Diff }) {
  if (!diff.lines.length) return null;
  return <div className="skills-diff" role="group" aria-label={uiText("What changed")}>
    {diff.lines.map((line, i) => line.op === '…' ? <div key={i} className="fold">{line.text} {uiText("unchanged")} {line.text === '1' ? uiText("line") : uiText("lines")}</div>
      : <div key={i} className={line.op === '+' ? 'add' : line.op === '-' ? 'del' : 'keep'}><span aria-hidden="true">{line.op}</span>{line.text || ' '}</div>)}
    {diff.cut && <div className="fold">{uiText("The rest is not shown")}</div>}
  </div>;
}

function EvidenceChip({ evidence, known, onPath, onConversation, onNotebook }: { evidence: Evidence; known: boolean; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void }) {
  const label = evidence.label || evidence.ref;
  if (evidence.kind === 'cell') return <button className="skills-chip" onClick={() => { askCell(evidence.ref); onNotebook(); }} title={uiText("Open the cell in the Notebook")}><Icon name="code" size={13} />{label}</button>;
  if (evidence.kind === 'file') return <button className="skills-chip" onClick={() => onPath(evidence.ref)} title={evidence.ref}><Icon name="file" size={13} />{label}</button>;
  if (evidence.kind === 'conversation' && known) return <button className="skills-chip" onClick={() => onConversation(evidence.ref)}><Icon name="prompt" size={13} />{evidence.label || uiText("The conversation")}</button>;
  return <span className="skills-chip quiet" title={evidence.kind === 'note' ? undefined : evidence.ref}>{evidence.kind === 'note' ? '“' + label.trim().replace(/^["“'‘]+|["”'’]+$/g, '') + '”' : label}</span>;
}
