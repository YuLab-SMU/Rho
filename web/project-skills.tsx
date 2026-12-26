import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { when } from './home.js';
import { Icon } from './icons.js';
import { AgentMarkdown } from './markdown.js';
import { askCell } from '@rho-workspace/plugin-kernel/ui-light';
import { didWhat, failure, headline, skillPath, skillTitle, askedSkill, answeredSkill, useAuthor, useSkillList, type Author, type SkillList } from './skills-work.js';
import { ActionButton, easings, RollingNumber, ScrollSnapRail, springs } from './ui/index.js';
import { localAgentLabel, type LocalSkillItem } from './composer-autocomplete.js';
import { useLocalAgentSkills } from './composer-skills.js';
import './skills.css';

// Unified Skills workbench:
// 1. Installed Agent Skills (cold-read from local ~/.codex/skills, ~/.claude/skills, ~/.agents/skills,
//    ~/.gemini/antigravity/skills, ~/.workbuddy/skills, ~/.codebuddy/skills, and project skill dirs)
//    with full SKILL.md preview and one-click "Use in chat".
// 2. Project Skills (.claude/skills change journal, evidence chips, diff & Undo).
type List = SkillList;
type Summary = List['skills'][number];
type Read = RhoOutput<'skills.read'>;
type LocalRead = RhoOutput<'agent.skills.read'>;
type Change = Read['changes'][number];
type Evidence = Change['evidence'][number];
type Diff = Change['diff'];
export const skillsPageLimits = { changes: 20 };
const subtitleVerb = { recorded: 'changed', removed: 'removed', get undone() { return uiText("undid a change to"); }, outside: 'changed', reviewed: 'reviewed' } as const;

type SkillsTab = 'installed' | 'project';

export function SkillsPage({ client, snapshot, onPath, onConversation, onNotebook, onRhoSkills, onAskAgent, onUseSkill }: {
  client: BrowserClient; snapshot: WorkspaceSnapshot;
  onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void;
  onRhoSkills?: () => void; onAskAgent?: () => void; onUseSkill?: (skillName: string) => void;
}) {
  const projectId = snapshot.project.id;
  const { list, problem, again } = useSkillList(client, projectId, refreshKey(snapshot, 'skills.changed', 'external'));
  const local = useLocalAgentSkills(client, snapshot, true);
  const author = useAuthor(snapshot);
  // A project skill chosen on another page opens directly on Project Skills.
  const initialProjectSkill = askedSkill();
  const [chosen, setChosen] = useState<string | null>(initialProjectSkill);
  const [showing, setShowing] = useState(initialProjectSkill !== null);
  const [tabChoice, setTabChoice] = useState<SkillsTab | null>(initialProjectSkill ? 'project' : null);
  const [query, setQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [showingLocal, setShowingLocal] = useState(false);
  useEffect(answeredSkill, []);

  const skills = list?.skills ?? [], removed = list?.removed ?? [];
  const installedSkills = local.list?.skills ?? [];
  const tab: SkillsTab = !local.allowed
    ? 'project'
    : tabChoice ?? (skills.length > 0 || removed.length > 0 ? 'project' : 'installed');

  // Project skills selection
  const newest = [...skills, ...removed].filter(s => s.last).sort((a, b) => b.last!.at.localeCompare(a.last!.at))[0] ?? skills[0] ?? null;
  const name = chosen && [...skills, ...removed].some(s => s.name === chosen) ? chosen : newest?.name ?? null;
  const choose = (next: string) => { setChosen(next); setShowing(true); };
  const latest = newest?.last;

  // Installed skills filtering (supports skill name, Chinese/English description, and Agent family)
  const agentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of installedSkills) {
      for (const a of item.agents) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [installedSkills]);

  const visibleInstalled = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return installedSkills.filter(item => {
      if (agentFilter !== 'all' && !item.agents.includes(agentFilter)) return false;
      if (!needle) return true;
      return [item.name, item.description, item.displayPath, ...item.agents.map(localAgentLabel)]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }, [installedSkills, agentFilter, query]);

  const selectedLocal = visibleInstalled.find(s => s.id === selectedLocalId) ?? visibleInstalled[0] ?? null;
  const chooseLocal = (id: string) => { setSelectedLocalId(id); setShowingLocal(true); };

  return <section className="project-page skills-page" aria-labelledby="skills-title">
    <header className="page-heading skills-page-heading">
      <div>
        <h1 id="skills-title">{uiText("Skills")}</h1>
        {tab === 'installed' ? (
          <p>
            {local.loading && !local.list
              ? uiText("Scanning installed Agent skills on this machine…")
              : <>
                  <RollingNumber value={installedSkills.length} /> {uiText(installedSkills.length === 1 ? "installed skill your Agents load natively · type" : "installed skills your Agents load natively · type")} <code>/</code> {uiText("or")} <code>$</code> {uiText("in chat to autocomplete")}
                </>}
          </p>
        ) : (
          <>
            {list && skills.length === 0 && <p>{uiText("Project-scoped conventions saved in")} <code>.claude/skills/</code> {uiText("for this project")}</p>}
            {list && skills.length > 0 && <p><RollingNumber value={skills.length} /> {skills.length === 1 ? uiText("skill") : uiText("skills")} {uiText("available in this project")}{latest ? ` · ${latest.kind === 'outside' ? skillTitle(newest!.name) + (" " + uiText("was changed outside Rho")) : author(latest.by).name + ' ' + subtitleVerb[latest.kind] + ' ' + skillTitle(newest!.name)} ${when(latest.at).text.toLowerCase()}` : ''}</p>}
          </>
        )}
      </div>
      <div className="skills-head-links">
        {tab === 'installed' && local.allowed && (
          <ActionButton className="small-button" loading={local.loading} loadingLabel={uiText("Refreshing…")} onClick={local.refresh}>
            <Icon name="refresh" size={14} />{uiText("Refresh")}
          </ActionButton>
        )}
        {onRhoSkills && <button className="small-button" onClick={onRhoSkills}><Icon name="tool" size={14} />{uiText("Built-in Rho Skills")}</button>}
      </div>
    </header>

    {local.allowed && (
      <div className="skills-bar">
        <ScrollSnapRail className="skills-layer-pills" role="tablist" aria-label={uiText("Skill sources")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'installed'}
            className={'skills-layer-pill layer-agent-local' + (tab === 'installed' ? ' selected' : '')}
            onClick={() => setTabChoice('installed')}
          >
            {tab === 'installed' && <motion.span layoutId="project-skills-tab-pill" className="skills-layer-pill-bg" transition={springs.pill} aria-hidden="true" />}
            <span className="skills-layer-pill-content">
              <Icon name="spark" size={13} />
              <span>{uiText("Installed Agent Skills")}</span>
              <em><RollingNumber value={installedSkills.length} /></em>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'project'}
            className={'skills-layer-pill layer-project' + (tab === 'project' ? ' selected' : '')}
            onClick={() => setTabChoice('project')}
          >
            {tab === 'project' && <motion.span layoutId="project-skills-tab-pill" className="skills-layer-pill-bg" transition={springs.pill} aria-hidden="true" />}
            <span className="skills-layer-pill-content">
              <Icon name="book" size={13} />
              <span>{uiText("Project Conventions")}</span>
              <em><RollingNumber value={skills.length} /></em>
            </span>
          </button>
        </ScrollSnapRail>

        {tab === 'installed' && (
          <label className="skills-search">
            <Icon name="search" size={15} />
            <span className="visually-hidden">{uiText("Search installed skills")}</span>
            <input value={query} onChange={event => setQuery(event.target.value)} placeholder={uiText("Search by name or topic…")} />
            {query && <button type="button" className="icon-button skills-search-clear" aria-label={uiText("Clear search")} onClick={() => setQuery('')}><Icon name="close" size={13} /></button>}
          </label>
        )}
      </div>
    )}

    {tab === 'installed' && local.allowed ? (
      <>
        {agentCounts.length > 1 && (
          <div className="skills-agent-chips" role="group" aria-label={uiText("Filter by Agent directory")}>
            <button type="button" className={'skills-agent-chip' + (agentFilter === 'all' ? ' selected' : '')} onClick={() => setAgentFilter('all')}>
              {uiText("All")} <em>{installedSkills.length}</em>
            </button>
            {agentCounts.map(([agentId, count]) => (
              <button key={agentId} type="button" className={'skills-agent-chip' + (agentFilter === agentId ? ' selected' : '')} onClick={() => setAgentFilter(agentId)}>
                {localAgentLabel(agentId)} <em>{count}</em>
              </button>
            ))}
          </div>
        )}
        {local.problem && <div className="inline-error" role="alert"><p>{local.problem}</p><button onClick={local.refresh}>{uiText("Try again")}</button></div>}
        {local.loading && !local.list ? (
          <p className="quiet-empty" role="status">{uiText("Reading installed Agent skill folders…")}</p>
        ) : installedSkills.length === 0 ? (
          <div className="skills-empty rho-grid-crosshair">
            <div className="skills-empty-head">
              <span className="skills-empty-mark" aria-hidden="true"><Icon name="spark" size={18} /></span>
              <div>
                <h2>{uiText("No installed Agent skills found")}</h2>
                <p>{uiText("Rho reads installed")} <code>SKILL.md</code> {uiText("folders from your local Codex, Claude Code, Antigravity, OpenCode, Cursor, WorkBuddy, and shared")} <code>~/.agents/skills</code> {uiText("directories without starting an Agent.")}</p>
              </div>
            </div>
            <small>{uiText("Install a skill into")} <code>~/.agents/skills/</code>, <code>~/.codex/skills/</code>{uiText(", or")} <code>~/.claude/skills/</code> {uiText("and click Refresh.")}</small>
          </div>
        ) : (
          <div className={'skills-layout' + (showingLocal && selectedLocal ? ' showing' : '') + (selectedLocal ? '' : ' none-yet')}>
            <nav className="skills-index" aria-label={uiText("Installed Agent skills")}>
              <div className="skills-index-sticky">
                <div className="skills-index-head">
                  <h2>{agentFilter === 'all' ? uiText("Installed skills") : localAgentLabel(agentFilter)}</h2>
                  <span><RollingNumber value={visibleInstalled.length} />{(query.trim() || agentFilter !== 'all') && <> / {installedSkills.length}</>}</span>
                </div>
                {visibleInstalled.length > 0 ? (
                  <ul className="skills-list">
                    {visibleInstalled.map(item => (
                      <li key={item.id}>
                        <button
                          className={'skills-row layer-' + (item.scope === 'project' ? 'project' : 'agent-local')}
                          aria-current={item.id === selectedLocal?.id ? 'true' : undefined}
                          title={item.displayPath}
                          onClick={() => chooseLocal(item.id)}
                        >
                          {item.id === selectedLocal?.id && <span className="skills-row-bar" aria-hidden="true" />}
                          <span className="skills-row-head">
                            <strong>{item.name}</strong>
                            <span className="skills-row-layer">{item.scope === 'project' ? uiText("Project") : item.system ? uiText("Built-in") : localAgentLabel(item.agents[0] ?? uiText("agents"))}</span>
                          </span>
                          {item.description && <span className="skills-row-desc">{item.description}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="skills-index-empty">
                    <p>{uiText("No matching skills")}</p>
                    <button className="text-button" onClick={() => { setQuery(''); setAgentFilter('all'); }}>{uiText("Reset filter")}</button>
                  </div>
                )}
              </div>
            </nav>
            {selectedLocal ? (
              <InstalledSkillDetail
                key={selectedLocal.id}
                client={client}
                projectId={projectId}
                item={selectedLocal}
                projectMatch={selectedLocal.scope === 'project' ? skills.find(s => s.name === selectedLocal.name) ?? null : null}
                onOpenProjectSkill={name => { setTabChoice('project'); choose(name); }}
                onPath={onPath}
                onBack={() => setShowingLocal(false)}
                onUseSkill={onUseSkill && (selected => { setShowingLocal(true); onUseSkill(selected); })}
              />
            ) : (
              <div className="skills-detail-empty rho-grid-crosshair">
                <h2>{uiText("No matching skills")}</h2>
                <p>{uiText("Try a different skill name or keyword.")}</p>
                <button className="small-button" onClick={() => { setQuery(''); setAgentFilter('all'); }}>{uiText("Show all installed skills")}</button>
              </div>
            )}
          </div>
        )}
      </>
    ) : (
      <>
        {problem && <div className="inline-error" role="alert"><p>{uiText("The skills could not be read.")} {problem}</p><button onClick={() => void again()}>{uiText("Try again")}</button></div>}
        {!list && !problem ? <p className="quiet-empty" role="status">{uiText("Reading the skills…")}</p>
          : list && !name ? <div className="skills-empty rho-grid-crosshair">
              <div className="skills-empty-head">
                <span className="skills-empty-mark" aria-hidden="true"><Icon name="book" size={18} /></span>
                <div>
                  <h2>{uiText("No project conventions yet")}</h2>
                  <p>{uiText("When you correct how your Agent works in this project, or it finds why something failed, it records that here so the next conversation starts from it.")}</p>
                </div>
              </div>
              <ul className="skills-empty-examples" aria-label={uiText("Example conventions to tell the Agent")}>
                {[uiText("For this project we report proportions as percentages."), uiText("Remember how we filter the cells, so the next analysis does the same.")].map(t => <li key={t}><Icon name="prompt" size={13} /><span>“{t}”</span></li>)}
              </ul>
              {onAskAgent && <div className="skills-empty-actions"><button className="primary small-button" onClick={onAskAgent}><Icon name="chat" size={14} />{uiText("Tell the Agent a convention")}</button></div>}
              <small>{uiText("Saved as")} <code>SKILL.md</code> {uiText("files under")} <code>.claude/skills/</code>{uiText(". Claude Code loads them natively; other Agents read them through Rho.")}</small>
            </div>
          : list && <div className={'skills-layout' + (showing && name ? ' showing' : '')}
            data-single={skills.length === 1 && !removed.length && !!name || undefined}>
            <nav className="skills-index" aria-label={uiText("Project skills")}>
              <div className="skills-index-sticky">
                <div className="skills-index-head"><h2>{uiText("Project skills")}</h2><span><RollingNumber value={skills.length} /></span></div>
                {skills.length > 0 && <ul className="skills-list">{skills.map(s => <li key={s.name}><SkillRow skill={s} current={s.name === name} author={author} onChoose={() => choose(s.name)} /></li>)}</ul>}
                {removed.length > 0 && <details className="skills-removed" open={removed.some(s => s.name === name)}>
                  <summary><Twisty />{uiText("Removed")} <span className="section-count"><RollingNumber value={removed.length} /></span></summary>
                  <ul className="skills-list">{removed.map(s => <li key={s.name}><SkillRow skill={s} current={s.name === name} author={author} onChoose={() => choose(s.name)} /></li>)}</ul>
                </details>}
              </div>
            </nav>
            {name && <SkillDetail key={name} client={client} snapshot={snapshot} name={name} summary={[...skills, ...removed].find(s => s.name === name)!} author={author}
              onBack={() => setShowing(false)} onPath={onPath} onConversation={onConversation} onNotebook={onNotebook} onChanged={() => void again()} onUseSkill={onUseSkill && (selected => { setShowing(true); onUseSkill(selected); })} />}
          </div>}
      </>
    )}
  </section>;
}

function InstalledSkillDetail({ client, projectId, item, projectMatch, onOpenProjectSkill, onPath, onBack, onUseSkill }: {
  client: BrowserClient; projectId: string; item: LocalSkillItem; projectMatch?: Summary | null; onOpenProjectSkill?: (name: string) => void; onPath?: (path: string) => void; onBack: () => void; onUseSkill?: (name: string) => void;
}) {
  const [read, setRead] = useState<LocalRead | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const projectStatus = projectMatch ? skillStatus(!!projectMatch.outside, projectMatch.last ?? null) : null;

  const load = () => {
    setLoading(true);
    setProblem('');
    void client.call('agent.skills.read', { projectId, id: item.id }).then(
      value => { setRead(value); setLoading(false); },
      error => { setProblem(failure(error)); setLoading(false); },
    );
  };

  useEffect(() => { load(); }, [client, projectId, item.id]);

  return (
    <motion.article
      className="skills-detail"
      aria-labelledby="skill-title"
      initial={{ opacity: 0, x: 14 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.2, ease: easings.outExpo }}
    >
      <button className="text-button skills-back" onClick={onBack}><Icon name="back" size={14} />{uiText("All skills")}</button>
      <header className="skills-detail-head">
        <div>
          <div className="skills-detail-kicker">
            <span className={'skills-layer-badge layer-' + (item.scope === 'project' ? 'project' : 'agent-local')}>
              <Icon name={item.scope === 'project' ? 'book' : 'spark'} size={12} />
              {item.scope === 'project' ? uiText("Project skill") : uiText("Installed locally")}
            </span>
            {item.agents.map(a => <span key={a} className="skills-identity-state">{localAgentLabel(a)}</span>)}
            {projectStatus && <span className={'skills-status-badge tone-' + projectStatus.tone} title={projectStatus.label}>{projectStatus.label}</span>}
          </div>
          <h2 id="skill-title">{item.name}</h2>
          {item.description && <p>{item.description}</p>}
        </div>
        <div className="skills-head-links">
          {onUseSkill && (
            <button type="button" className="primary small-button" title={uiText("Insert into the draft without sending")} onClick={() => onUseSkill(item.name)}>
              <Icon name="chat" size={14} />{uiText("Use in chat")}
            </button>
          )}
          {projectMatch && onPath && (
            <button type="button" className="small-button" onClick={() => onPath(skillPath(projectMatch.name))} title={skillPath(projectMatch.name)}>
              <Icon name="document" size={14} />{uiText("Edit the file")}
            </button>
          )}
        </div>
      </header>
      {projectStatus?.tone === 'outside' && projectMatch && (
        <div className="skills-banner tone-outside" role="status">
          <Icon name="info" size={14} />
          <span>{uiText("This project skill was written outside Rho and has no recorded review.")}</span>
          {onOpenProjectSkill && <button type="button" className="small-button skills-review-btn" onClick={() => onOpenProjectSkill(projectMatch.name)}>{uiText("Review in Project Conventions")}</button>}
        </div>
      )}
      <section className="skills-identity" aria-label={uiText("Skill locations")}>
        <dl className="skills-metadata">
          <dt>{uiText("Invoke in chat")}</dt>
          <dd><code>${item.name}</code> {uiText("(Codex) or")} <code>/{item.name}</code> {uiText("(Claude / ACP)")}</dd>
          <dt>{uiText("Source file")}</dt>
          <dd><code>{item.displayPath}</code></dd>
          {item.sources.length > 1 && (
            <>
              <dt>{uiText("Also found in")}</dt>
              <dd>{item.sources.slice(1).map(s => <code key={s.displayPath} style={{ marginRight: 6 }}>{s.displayPath}</code>)}</dd>
            </>
          )}
        </dl>
      </section>
      {problem && <div className="inline-error" role="alert"><p>{problem}</p><button onClick={load}>{uiText("Try again")}</button></div>}
      {loading && <p className="quiet-empty" role="status">{uiText("Reading")} {item.name}…</p>}
      {!loading && !problem && read && (
        <section className="skills-text" aria-labelledby="skills-text-title">
          <h3 id="skills-text-title">{uiText("Instructions (SKILL.md)")}</h3>
          <div className="skills-md"><AgentMarkdown text={withoutFrontmatter(read.content, item.name)} streaming={false} /></div>
          {read.truncated && <p className="skills-note">{uiText("Preview truncated to the first 64 KiB of this skill file.")}</p>}
        </section>
      )}
    </motion.article>
  );
}

// Honest provenance/review badge for project conventions in `.claude/skills/`.
// All active files on disk are already loaded by Agents; Rho does not invent a hidden gate or
// claim a convention was verified unless recorded directly by the person at this machine.
function skillStatus(outside: boolean, last: { kind: string; by: string; undoneBy?: string | null; evidence?: readonly unknown[] } | null): { label: string; shortLabel: string; tone: 'outside' | 'agent' | 'person' | 'neutral' } | null {
  if (outside || !last) return { label: uiText("Unreviewed outside edit"), shortLabel: uiText("Outside edit"), tone: 'outside' };
  if (last.kind === 'removed' || last.undoneBy) return null;
  if (last.kind === 'outside') return { label: uiText("Unreviewed outside edit"), shortLabel: uiText("Outside edit"), tone: 'outside' };
  if (last.kind === 'reviewed' && last.by === 'browser:local') return { label: uiText("Reviewed by you"), shortLabel: uiText("Reviewed"), tone: 'person' };
  if (last.by === 'browser:local') return { label: uiText("Recorded by you"), shortLabel: uiText("Yours"), tone: 'person' };
  return { label: uiText("Agent-proposed · active"), shortLabel: uiText("Agent · active"), tone: 'agent' };
}

function SkillRow({ skill, current, author, onChoose }: { skill: Summary; current: boolean; author: (by: string) => Author; onChoose: () => void }) {
  const last = skill.last;
  const status = skill.version === null && !skill.problem ? null : skillStatus(!!skill.outside, last);
  return <button className="skills-row" aria-current={current ? 'true' : undefined} onClick={onChoose} title={skillPath(skill.name)}>
    {current && <span className="skills-row-bar" aria-hidden="true" />}
    <span className="skills-row-head">
      <strong>{skillTitle(skill.name)}</strong>
      {status && <span className={'skills-status-badge tone-' + status.tone} title={status.label}>{status.shortLabel}</span>}
    </span>
    {skill.description && <span className="skills-row-desc">{skill.description}</span>}
    {(skill.problem || last) && <small>{skill.problem ? <span className="skills-row-problem">{skill.problem}</span>
      : !last ? null
      : skill.outside ? uiText("Changed outside Rho")
      : `${last.kind === 'outside' ? uiText("Changed outside Rho") : didWhat(last, author(last.by).name)} · ${when(last.at).text}`}</small>}
  </button>;
}

function SkillDetail({ client, snapshot, name, summary, author, onBack, onPath, onConversation, onNotebook, onChanged, onUseSkill }: { client: BrowserClient; snapshot: WorkspaceSnapshot; name: string; summary: Summary; author: (by: string) => Author; onBack: () => void; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void; onChanged: () => void; onUseSkill?: (name: string) => void }) {
  const projectId = snapshot.project.id;
  const [read, setRead] = useState<Read | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [undoProblem, setUndoProblem] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewProblem, setReviewProblem] = useState('');
  const again = () => client.call('skills.read', { projectId, name, limit: skillsPageLimits.changes }).then(value => { setRead(value); setProblem(''); }, error => setProblem(failure(error)));
  useEffect(() => { setReviewProblem(''); void again(); }, [client, projectId, name, refreshKey(snapshot, 'skills.changed', 'external')]);
  const [newest, ...earlier] = read?.changes ?? [];
  // Only the newest file-changing entry Rho recorded is undone here, while the file is as it left it.
  const undoable = !!newest && newest.kind !== 'outside' && newest.kind !== 'reviewed' && !newest.undoneBy && !read?.outside;
  const canReview = snapshot.catalog.operations.some(o => o.method === 'skills.review' && o.authorized);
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
  const who = (change: Change) => { const a = author(change.by); const label = didWhat(change, a.name);
    return a.conversationId ? <button className="text-button skills-who" onClick={() => onConversation(a.conversationId!)} title={uiText("Open the conversation")}>{label}</button> : label; };
  const conversations = new Set((snapshot.conversations ?? []).map(c => c.conversationId));
  const evidence = (e: Evidence) => <EvidenceChip key={e.kind + e.ref} evidence={e} known={conversations.has(e.ref)} onPath={onPath} onConversation={onConversation} onNotebook={onNotebook} />;
  const status = read?.skill ? skillStatus(!!read.outside, newest ?? null) : null;
  const agentActiveUnreviewed = status?.tone === 'agent' && !!newest;
  return <motion.article
    className="skills-detail"
    aria-labelledby="skill-title"
    initial={{ opacity: 0, x: 18 }}
    animate={{ opacity: 1, x: 0 }}
    transition={{ duration: 0.2, ease: easings.outExpo }}
  >
    <button className="text-button skills-back" onClick={onBack}><Icon name="back" size={14} />{uiText("All skills")}</button>
    <header className="skills-detail-head">
      <div>
        {status && !read?.outside && <div className="skills-detail-kicker"><span className={'skills-status-badge tone-' + status.tone}>{status.label}</span></div>}
        <h2 id="skill-title">{skillTitle(name)}</h2>{(read?.skill?.description ?? summary.description) && <p>{read?.skill?.description ?? summary.description}</p>}
      </div>
      <div className="skills-head-links">
        {read?.skill && onUseSkill && <button className="primary small-button" title={uiText("Insert into the draft without sending")} onClick={() => onUseSkill(name)}><Icon name="chat" size={14} />{uiText("Use in chat")}</button>}
        {read?.skill && <button className="small-button" onClick={() => onPath(skillPath(name))} title={skillPath(name)}><Icon name="document" size={14} />{uiText("Edit the file")}</button>}
      </div>
    </header>
    {problem && <div className="inline-error" role="alert"><p>{problem}</p><button onClick={() => void again()}>{uiText("Try again")}</button></div>}
    {!read && !problem && <p className="quiet-empty" role="status">{uiText("Reading")} {skillTitle(name)}…</p>}
    {summary.problem && <p className="skills-note" role="status">{summary.problem}</p>}
    {read?.outside && (read.outside.since === null && !newest
      ? <div className="skills-banner tone-outside" role="status"><Icon name="info" size={14} /><span>{uiText("This version was written outside Rho. It is available to Agents and has no recorded review.")}</span>
        {read.skill && canReview && <ActionButton className="small-button skills-review-btn" loading={reviewing} loadingLabel={uiText("Saving…")} onClick={() => void markReviewed(read.skill!.version)}>{uiText("Mark reviewed")}</ActionButton>}</div>
      : <section className="skills-change outside" aria-label={uiText("Changed outside Rho")}>
        <p className="skills-change-reason">{uiText("Changed outside Rho since the last recorded change")}</p>
        <p className="skills-change-meta"><Counts added={read.outside.added} removed={read.outside.removed} /> {uiText("· Active for Agents now without a recorded review or linked evidence; the next change recorded here starts from it")}</p>
        <DiffLines diff={read.outside.diff} />
        {read.skill && canReview && <div className="skills-change-actions"><ActionButton className="small-button" loading={reviewing} loadingLabel={uiText("Saving…")} onClick={() => void markReviewed(read.skill!.version)}>{uiText("Mark reviewed")}</ActionButton></div>}
      </section>)}
    {agentActiveUnreviewed && <div className="skills-banner tone-agent" role="status"><Icon name="info" size={14} /><span>{uiText("Last updated by")} {author(newest.by).name} {uiText("and active for future sessions now. Review the reason, evidence, and diff below, or undo if you did not intend to adopt this convention.")}</span>
      {read?.skill && canReview && <ActionButton className="small-button skills-review-btn" loading={reviewing} loadingLabel={uiText("Saving…")} onClick={() => void markReviewed(read.skill!.version)}>{uiText("Mark reviewed")}</ActionButton>}</div>}
    {reviewProblem && <p className="inline-error" role="alert">{reviewProblem}</p>}
    {newest && <section className={'skills-change newest' + (newest.undoneBy ? ' undone' : '')} aria-label={uiText("Newest change")}>
      <p className="skills-change-reason">{headline(newest)}</p>
      <p className="skills-change-meta">{who(newest)} · {when(newest.at).text} · <Counts added={newest.added} removed={newest.removed} /></p>
      {newest.evidence.length > 0 ? <div className="skills-evidence">{newest.evidence.map(evidence)}</div>
        : newest.kind === 'recorded' && !newest.undoneBy && <p className="skills-no-evidence">{uiText("No linked evidence attached to this change.")}</p>}
      <ChangeDiff change={newest} />
      {(undoable || undoProblem) && <div className="skills-change-actions">
        {undoable && <ActionButton loading={busy} loadingLabel={uiText("Undoing…")} onClick={() => void undo(newest)}>{newest.kind === 'removed' ? uiText("Bring it back") : newest.kind === 'undone' ? uiText("Put the change back") : uiText("Undo this change")}</ActionButton>}
        {undoProblem && <p role="alert">{undoProblem}</p>}
      </div>}
    </section>}
    {read?.skill ? <section className="skills-text" aria-labelledby="skills-text-title"><h3 id="skills-text-title">{uiText("What Agents read")}</h3><div className="skills-md"><AgentMarkdown text={withoutTitle(read.skill.body, name)} streaming={false} /></div></section>
      : read && <p className="skills-note">{uiText("This skill was removed. Its changes are kept below.")}</p>}
    {earlier.length > 0 && <section className="skills-history" aria-labelledby="skills-history-title">
      <h3 id="skills-history-title">{uiText("Earlier changes")}</h3>
      <ol>{earlier.map(change => <li key={change.id} className={change.undoneBy ? 'undone' : undefined}>
        <details>
          <summary>
            <Twisty />
            <span className="skills-history-reason">{headline(change)}</span>
            <small>{didWhat(change, author(change.by).name)} · {when(change.at).text}{change.undoneBy ? (" " + uiText("· undone")) : ''}</small>
            <Counts added={change.added} removed={change.removed} />
          </summary>
          {change.evidence.length > 0 && <div className="skills-evidence">{change.evidence.map(evidence)}</div>}
          <ChangeDiff change={change} />
        </details>
      </li>)}</ol>
      {(read?.omitted ?? 0) > 0 && <p className="quiet-empty">{read!.omitted} {uiText("older")} {read!.omitted === 1 ? uiText("change") : uiText("changes")} {uiText("kept")}</p>}
    </section>}
  </motion.article>;
}

const Twisty = () => <span className="skills-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>;
// The text's own first heading is left out when it only repeats the skill's name.
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const withoutTitle = (body: string, name: string) => body.replace(/^\s*# (.+)\n+/, (line, title: string) => words(title) === words(name) ? '' : line);
const withoutFrontmatter = (text: string, name: string) => withoutTitle(text.replace(/^---[\s\S]*?\n---\n?/, ''), name);
const Counts = ({ added, removed }: { added: number; removed: number }) => <span className="skills-counts" aria-label={uiText("{0} lines added, {1} removed", added, removed)}><span className="added">+{added}</span> <span className="removed">−{removed}</span></span>;

// A change that writes or removes the whole file says enough in its reason; the text is a click away.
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

// Evidence opens where it came from when Rho has it; a conversation Rho does not hold (an Agent
// outside Rho naming its own) is shown as the Agent described it.
function EvidenceChip({ evidence, known, onPath, onConversation, onNotebook }: { evidence: Evidence; known: boolean; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void }) {
  const label = evidence.label || evidence.ref;
  if (evidence.kind === 'cell') return <button className="skills-chip" onClick={() => { askCell(evidence.ref); onNotebook(); }} title={uiText("Open the cell in the Notebook")}><Icon name="code" size={13} />{label}</button>;
  if (evidence.kind === 'file') return <button className="skills-chip" onClick={() => onPath(evidence.ref)} title={evidence.ref}><Icon name="file" size={13} />{label}</button>;
  if (evidence.kind === 'conversation' && known) return <button className="skills-chip" onClick={() => onConversation(evidence.ref)}><Icon name="prompt" size={13} />{evidence.label || uiText("The conversation")}</button>;
  return <span className="skills-chip quiet" title={evidence.kind === 'note' ? undefined : evidence.ref}>{evidence.kind === 'note' ? '“' + label.trim().replace(/^["“'‘]+|["”'’]+$/g, '') + '”' : label}</span>;
}
