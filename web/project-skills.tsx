import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { when } from './home.js';
import { Icon } from './icons.js';
import { AgentMarkdown } from './markdown.js';
import { askCell } from '@rho-workspace/plugin-kernel/ui-light';
import { size } from './project.js';
import { didWhat, failure, headline, skillPath, skillTitle, askedSkill, answeredSkill, useAuthor, useSkillList, type Author, type SkillList } from './skills-work.js';
import { ActionButton, AnchoredPopover, easings, RollingNumber } from './ui/index.js';
import { localAgentLabel, type LocalSkillItem } from './composer-autocomplete.js';
import { useLocalAgentSkills } from './composer-skills.js';
import {
  buildSkillTree,
  buildStarterPrompts,
  downloadSkillMarkdown,
  skillFileIcon,
  SkillIconBadge,
  splitSkillMarkdown,
  type SkillFileEntry,
  type SkillTreeNode,
} from './skill-visuals.js';
import './skills.css';
import './skills-workbench.css';

// Unified Skills workbench:
// 1. Clean 2-column catalog grid covering Project skills (.claude/skills/), Installed Agent
//    skills (~/.codex, ~/.claude, ~/.agents, etc.), and Built-in Rho operation skills.
// 2. Editorial Detail view (identity hero, clickable starter prompts, rendered SKILL.md,
//    bundled file list, change journal, and aligned metadata table).
// 3. Package Studio & Visual Editor (nested skill folder file tree, structured Name +
//    Description fields with character count, live preview, and project skill create/edit).

type List = SkillList;
type Summary = List['skills'][number];
type Read = RhoOutput<'skills.read'>;
type LocalRead = RhoOutput<'agent.skills.read'>;
type OperationSummary = NonNullable<WorkspaceSnapshot['catalog']['skills']>[number];
type Change = Read['changes'][number];
type Evidence = Change['evidence'][number];
type Diff = Change['diff'];

export const skillsPageLimits = { changes: 20 };

type CatalogTab = 'all' | 'installed' | 'project' | 'builtin';
type ActiveSelection =
  | { kind: 'installed'; id: string; mode?: 'overview' | 'files'; file?: string }
  | { kind: 'project'; name: string; mode?: 'overview' | 'edit' }
  | { kind: 'builtin'; id: string; mode?: 'overview' | 'files' }
  | { kind: 'create-project' };

const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function SkillsPage({ client, snapshot, onPath, onConversation, onNotebook, onRhoSkills, onAskAgent, onUseSkill }: {
  client: BrowserClient; snapshot: WorkspaceSnapshot;
  onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void;
  onRhoSkills?: () => void; onAskAgent?: () => void; onUseSkill?: (skillName: string) => void;
}) {
  const projectId = snapshot.project.id;
  const { list, problem, again } = useSkillList(client, projectId, refreshKey(snapshot, 'skills.changed', 'external'));
  const local = useLocalAgentSkills(client, snapshot, true);
  const author = useAuthor(snapshot);
  const initialProjectSkill = askedSkill();

  const [selection, setSelection] = useState<ActiveSelection | null>(
    initialProjectSkill ? { kind: 'project', name: initialProjectSkill, mode: 'overview' } : null,
  );
  const [tab, setTab] = useState<CatalogTab>('all');
  const [query, setQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [showSystem, setShowSystem] = useState(true);
  const [filterOpen, setFilterOpen] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [expandedAll, setExpandedAll] = useState<Record<string, boolean>>({});
  const filterBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(answeredSkill, []);

  const projectSkills = list?.skills ?? [];
  const removedProjectSkills = list?.removed ?? [];
  const canChangeProjectSkills = snapshot.catalog.operations.some(o => o.method === 'skills.change' && o.authorized && o.state === 'available');
  const installedSkills = useMemo(() => {
    const raw = local.list?.skills ?? [];
    // Project conventions already appear in the Project section so avoid duplicate rows in `All`.
    return raw.filter(item => !(item.scope === 'project' && projectSkills.some(p => p.name === item.name)));
  }, [local.list?.skills, projectSkills]);

  const builtinSkills = useMemo<OperationSummary[]>(
    () => (snapshot.catalog.skills ?? []).filter(op => (op.owner ?? 'rho') === 'rho'),
    [snapshot.catalog.skills],
  );

  const agentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of installedSkills) {
      for (const a of item.agents) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [installedSkills]);

  const needle = query.trim().toLowerCase();

  const visibleProject = useMemo(() => {
    if (agentFilter !== 'all') return [];
    return projectSkills.filter(s => !needle || [s.name, skillTitle(s.name), s.description].join(' ').toLowerCase().includes(needle));
  }, [projectSkills, needle, agentFilter]);

  const visibleInstalled = useMemo(() => {
    return installedSkills.filter(item => {
      if (!showSystem && item.system) return false;
      if (agentFilter !== 'all' && !item.agents.includes(agentFilter)) return false;
      if (!needle) return true;
      return [item.name, item.description, item.displayPath, ...item.agents.map(localAgentLabel)]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }, [installedSkills, showSystem, agentFilter, needle]);

  const visibleUserInstalled = useMemo(() => visibleInstalled.filter(s => !s.system), [visibleInstalled]);
  const visibleSystemInstalled = useMemo(() => visibleInstalled.filter(s => !!s.system), [visibleInstalled]);

  const visibleBuiltin = useMemo(() => {
    if (agentFilter !== 'all') return [];
    return builtinSkills.filter(op => !needle || [op.id, op.name, op.presentation?.displayName, op.presentation?.description, op.intent].filter(Boolean).join(' ').toLowerCase().includes(needle));
  }, [builtinSkills, needle, agentFilter]);

  const totalCount = projectSkills.length + installedSkills.length + builtinSkills.length;
  const toggleSection = (key: string) => setCollapsedSections(prev => ({ ...prev, [key]: !prev[key] }));
  const isSectionOpen = (key: string) => !collapsedSections[key];

  // Detail / Studio / Creator View
  if (selection) {
    if (selection.kind === 'create-project') {
      return (
        <section className="project-page skills-page sw-page" aria-labelledby="skills-title">
          <ProjectSkillEditor
            client={client}
            projectId={projectId}
            initial={null}
            onBack={() => setSelection(null)}
            onSaved={savedName => {
              void again();
              local.refresh();
              setSelection({ kind: 'project', name: savedName, mode: 'overview' });
            }}
          />
        </section>
      );
    }
    if (selection.kind === 'installed') {
      const item = (local.list?.skills ?? []).find(s => s.id === selection.id);
      if (item) {
        return (
          <section className="project-page skills-page sw-page" aria-labelledby="skill-title">
            <InstalledSkillWorkbench
              key={item.id}
              client={client}
              projectId={projectId}
              item={item}
              initialMode={selection.mode ?? 'overview'}
              initialFile={selection.file}
              projectMatch={item.scope === 'project' ? projectSkills.find(s => s.name === item.name) ?? null : null}
              onBack={() => setSelection(null)}
              onOpenProjectSkill={name => setSelection({ kind: 'project', name, mode: 'overview' })}
              onPath={onPath}
              onUseSkill={onUseSkill}
            />
          </section>
        );
      }
    }
    if (selection.kind === 'project') {
      const summary = [...projectSkills, ...removedProjectSkills].find(s => s.name === selection.name);
      if (summary) {
        return (
          <section className="project-page skills-page sw-page" aria-labelledby="skill-title">
            <ProjectSkillWorkbench
              key={summary.name}
              client={client}
              snapshot={snapshot}
              name={summary.name}
              summary={summary}
              initialMode={selection.mode ?? 'overview'}
              author={author}
              onBack={() => setSelection(null)}
              onPath={onPath}
              onConversation={onConversation}
              onNotebook={onNotebook}
              onChanged={() => { void again(); local.refresh(); }}
              onUseSkill={onUseSkill}
            />
          </section>
        );
      }
    }
    if (selection.kind === 'builtin') {
      const op = builtinSkills.find(s => s.id === selection.id);
      if (op) {
        return (
          <section className="project-page skills-page sw-page" aria-labelledby="skill-title">
            <BuiltinSkillWorkbench
              key={op.id}
              client={client}
              projectId={projectId}
              skill={op}
              initialMode={selection.mode ?? 'overview'}
              onBack={() => setSelection(null)}
              onUseSkill={onUseSkill}
            />
          </section>
        );
      }
    }
  }

  const showProjectSection = (tab === 'all' && (visibleProject.length > 0 || removedProjectSkills.length > 0)) || tab === 'project';
  const showInstalledSection = (tab === 'all' || tab === 'installed') && local.allowed;
  const showBuiltinSection = (tab === 'all' && visibleBuiltin.length > 0) || tab === 'builtin';
  const nothingFound = Boolean(needle || agentFilter !== 'all') && visibleProject.length === 0 && visibleInstalled.length === 0 && visibleBuiltin.length === 0;
  const activeFilterCount = (agentFilter !== 'all' ? 1 : 0) + (!showSystem ? 1 : 0);

  return (
    <section className="project-page skills-page sw-page" aria-labelledby="skills-title">
      <div className="sw-catalog">
        <header className="sw-head">
          <div className="sw-head-title">
            <h1 id="skills-title">{getLanguage().t.skills}</h1>
            <span className="sw-head-count"><RollingNumber value={totalCount} /></span>
          </div>
          <div className="sw-head-actions">
            <label className="skills-search">
              <Icon name="search" size={14} />
              <span className="visually-hidden">{uiText("Search skills")}</span>
              <input
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder={uiText("Search skills…")}
              />
              {query && (
                <button type="button" className="icon-button skills-search-clear" aria-label={getLanguage().t.clearSearch} onClick={() => setQuery('')}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </label>
            {canChangeProjectSkills && (
              <button type="button" className="primary sw-new-btn" onClick={() => setSelection({ kind: 'create-project' })}>
                <Icon name="plus" size={14} />
                <span>{uiText("New skill")}</span>
              </button>
            )}
            {local.allowed && (
              <button
                type="button"
                className="icon-button sw-refresh-btn"
                aria-label={uiText("Refresh skills")}
                title={uiText("Rescan installed skill folders")}
                disabled={local.loading}
                onClick={() => { local.refresh(); void again(); }}
              >
                <Icon name="refresh" size={14} />
              </button>
            )}
          </div>
        </header>

        <div className="sw-subbar">
          <div className="sw-tabs" role="tablist" aria-label={uiText("Skill categories")}>
            <button type="button" role="tab" aria-selected={tab === 'all'} className={'sw-tab' + (tab === 'all' ? ' active' : '')} onClick={() => setTab('all')}>
              {uiText("All")} <em>{totalCount}</em>
            </button>
            {local.allowed && (
              <button type="button" role="tab" aria-selected={tab === 'installed'} className={'sw-tab' + (tab === 'installed' ? ' active' : '')} onClick={() => setTab('installed')}>
                {uiText("Installed")} <em>{installedSkills.length}</em>
              </button>
            )}
            <button type="button" role="tab" aria-selected={tab === 'project'} className={'sw-tab' + (tab === 'project' ? ' active' : '')} onClick={() => setTab('project')}>
              {getLanguage().t.project} <em>{projectSkills.length}</em>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'builtin'} className={'sw-tab' + (tab === 'builtin' ? ' active' : '')} onClick={() => setTab('builtin')}>
              {uiText("Built-in")} <em>{builtinSkills.length}</em>
            </button>
          </div>

          <div className="sw-filter-wrap">
            {local.allowed && agentCounts.length > 0 && (
              <>
                <button
                  ref={filterBtnRef}
                  type="button"
                  className={'sw-filter-btn' + (activeFilterCount > 0 ? ' filtered' : '')}
                  aria-haspopup="dialog"
                  aria-expanded={filterOpen}
                  title={uiText("Filter by Agent directory")}
                  onClick={() => setFilterOpen(v => !v)}
                >
                  <Icon name="list" size={14} />
                  <span>{agentFilter === 'all' ? uiText("Filter") : localAgentLabel(agentFilter)}</span>
                  {activeFilterCount > 0 && <span className="sw-item-tag">{activeFilterCount}</span>}
                </button>
                <AnchoredPopover
                  open={filterOpen}
                  anchor={filterBtnRef.current}
                  placement="bottom-end"
                  sideOffset={6}
                  onClose={() => setFilterOpen(false)}
                  className="sw-filter-pop"
                  role="dialog"
                  label={uiText("Filter skills by directory")}
                >
                  <div className="sw-pop-head">{uiText("Agent directory")}</div>
                  <button type="button" className={'sw-pop-item' + (agentFilter === 'all' ? ' selected' : '')} onClick={() => { setAgentFilter('all'); setFilterOpen(false); }}>
                    <span>{uiText("All directories")}</span>
                    <small>{installedSkills.length}</small>
                  </button>
                  {agentCounts.map(([agentId, count]) => (
                    <button key={agentId} type="button" className={'sw-pop-item' + (agentFilter === agentId ? ' selected' : '')} onClick={() => { setAgentFilter(agentId); setTab('installed'); setFilterOpen(false); }}>
                      <span>{localAgentLabel(agentId)}</span>
                      <small>{count}</small>
                    </button>
                  ))}
                  <div className="sw-pop-divider" />
                  <button type="button" className={'sw-pop-item' + (!showSystem ? ' selected' : '')} onClick={() => setShowSystem(v => !v)}>
                    <span>{showSystem ? uiText("Hide built-in system skills") : uiText("Show built-in system skills")}</span>
                  </button>
                  {onRhoSkills && (
                    <>
                      <div className="sw-pop-divider" />
                      <button type="button" className="sw-pop-item" onClick={() => { setFilterOpen(false); onRhoSkills(); }}>
                        <span><Icon name="server" size={13} />{uiText("Server &amp; extension skills")}</span>
                      </button>
                    </>
                  )}
                </AnchoredPopover>
              </>
            )}
          </div>
        </div>

        {problem && (
          <div className="inline-error" role="alert">
            <p>{uiText("Rho couldn't load project skills.")} {problem}</p>
            <button onClick={() => void again()}>{getLanguage().t.tryAgain}</button>
          </div>
        )}
        {local.problem && (
          <div className="inline-error" role="alert">
            <p>{local.problem}</p>
            <button onClick={local.refresh}>{uiText("Try again")}</button>
          </div>
        )}

        {nothingFound ? (
          <div className="sw-empty">
            <h2>{uiText("No matching skills")}</h2>
            <p>{uiText("No skill matched “")}{query.trim() || localAgentLabel(agentFilter)}”.</p>
            <div className="sw-empty-actions">
              <button type="button" className="small-button" onClick={() => { setQuery(''); setAgentFilter('all'); setShowSystem(true); }}>{uiText("Reset filter")}</button>
            </div>
          </div>
        ) : (
          <div className="sw-sections">
            {showProjectSection && (
              <section className="sw-section" aria-label={uiText("Project skills")}>
                <div className="sw-section-head">
                  <button type="button" className="sw-section-toggle" aria-expanded={isSectionOpen('project')} onClick={() => toggleSection('project')}>
                    <span>{getLanguage().t.project}</span>
                    <span className="sw-section-count">{visibleProject.length}</span>
                    <Icon name="chevron" size={13} />
                  </button>
                </div>
                {isSectionOpen('project') && (
                  visibleProject.length > 0 ? (
                    <ul className="skills-list sw-grid">
                      {visibleProject.map(skill => {
                        const status = skill.version === null && !skill.problem ? null : skillStatus(!!skill.outside, skill.last);
                        return (
                          <CatalogSkillItem
                            key={skill.name}
                            name={skill.name}
                            displayName={skillTitle(skill.name)}
                            description={skill.description || skillPath(skill.name)}
                            layer="project"
                            tag={status && status.tone !== 'person' ? { label: status.shortLabel, tone: status.tone } : undefined}
                            onOpen={() => setSelection({ kind: 'project', name: skill.name, mode: 'overview' })}
                            onUse={onUseSkill ? () => onUseSkill(skill.name) : undefined}
                            onInspect={() => setSelection({ kind: 'project', name: skill.name, mode: 'edit' })}
                            inspectLabel="Edit skill"
                          />
                        );
                      })}
                    </ul>
                  ) : tab === 'project' ? (
                    <div className="sw-empty">
                      <h2>{uiText("No project skills yet")}</h2>
                      <p>{uiText("Project skills live in")} <code>.claude/skills/</code> {uiText("and teach every Agent your rules for this repository — data filters, plotting conventions, or report standards.")}</p>
                      <div className="sw-empty-actions">
                        {canChangeProjectSkills && (
                          <button type="button" className="primary small-button" onClick={() => setSelection({ kind: 'create-project' })}>
                            <Icon name="plus" size={14} />{uiText("Create project skill")}
                          </button>
                        )}
                        {onAskAgent && (
                          <button type="button" className="small-button" onClick={onAskAgent}>
                            <Icon name="chat" size={14} />{uiText("Teach the Agent in chat")}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : null
                )}
                {isSectionOpen('project') && removedProjectSkills.length > 0 && (
                  <details className="skills-removed">
                    <summary><Twisty />{uiText("Removed project skills")} <span className="section-count">{removedProjectSkills.length}</span></summary>
                    <ul className="skills-list sw-grid">
                      {removedProjectSkills.map(skill => (
                        <CatalogSkillItem
                          key={skill.name}
                          name={skill.name}
                          displayName={skillTitle(skill.name)}
                          description={skill.description || uiText("Removed skill (history retained)")}
                          layer="project"
                          onOpen={() => setSelection({ kind: 'project', name: skill.name, mode: 'overview' })}
                        />
                      ))}
                    </ul>
                  </details>
                )}
              </section>
            )}

            {showInstalledSection && (
              <section className="sw-section" aria-label={uiText("Installed Agent skills")}>
                <div className="sw-section-head">
                  <button type="button" className="sw-section-toggle" aria-expanded={isSectionOpen('installed')} onClick={() => toggleSection('installed')}>
                    <span>{agentFilter === 'all' ? uiText("Installed") : localAgentLabel(agentFilter)}</span>
                    <span className="sw-section-count">{visibleUserInstalled.length}</span>
                    <Icon name="chevron" size={13} />
                  </button>
                </div>
                {isSectionOpen('installed') && (
                  local.loading && !local.list ? (
                    <p className="quiet-empty" role="status">{uiText("Scanning installed Agent skill directories…")}</p>
                  ) : visibleUserInstalled.length > 0 ? (
                    <>
                      <ul className="skills-list sw-grid">
                        {(tab === 'all' && !needle && !expandedAll.installed && visibleUserInstalled.length > 16
                          ? visibleUserInstalled.slice(0, 16)
                          : visibleUserInstalled
                        ).map(item => (
                          <CatalogSkillItem
                            key={item.id}
                            name={item.name}
                            displayName={item.name}
                            description={item.description || item.displayPath}
                            layer="installed"
                            iconDataUrl={item.iconDataUrl}
                            brandColor={item.brandColor}
                            onOpen={() => setSelection({ kind: 'installed', id: item.id, mode: 'overview' })}
                            onUse={onUseSkill ? () => onUseSkill(item.name) : undefined}
                            onInspect={() => setSelection({ kind: 'installed', id: item.id, mode: 'files' })}
                            inspectLabel="Browse files"
                          />
                        ))}
                      </ul>
                      {tab === 'all' && !needle && visibleUserInstalled.length > 16 && (
                        <button
                          type="button"
                          className="text-button sw-section-more"
                          onClick={() => setExpandedAll(prev => ({ ...prev, installed: !prev.installed }))}
                        >
                          {expandedAll.installed ? getLanguage().t.fewer : uiText("Show all {0} installed skills", visibleUserInstalled.length)}
                        </button>
                      )}
                    </>
                  ) : tab === 'installed' ? (
                    <div className="sw-empty">
                      <h2>{uiText("No installed Agent skills found")}</h2>
                      <p>{uiText("Install skills into")} <code>~/.agents/skills/</code>, <code>~/.codex/skills/</code>{uiText(", or")} <code>~/.claude/skills/</code> {uiText("and refresh.")}</p>
                    </div>
                  ) : null
                )}
              </section>
            )}

            {showInstalledSection && visibleSystemInstalled.length > 0 && (
              <section className="sw-section" aria-label={uiText("System Agent skills")}>
                <div className="sw-section-head">
                  <button type="button" className="sw-section-toggle" aria-expanded={isSectionOpen('system')} onClick={() => toggleSection('system')}>
                    <span>{uiText("Agent system")}</span>
                    <span className="sw-section-count">{visibleSystemInstalled.length}</span>
                    <Icon name="chevron" size={13} />
                  </button>
                </div>
                {isSectionOpen('system') && (
                  <ul className="skills-list sw-grid">
                    {visibleSystemInstalled.map(item => (
                      <CatalogSkillItem
                        key={item.id}
                        name={item.name}
                        displayName={item.name}
                        description={item.description || item.displayPath}
                        layer="installed"
                        iconDataUrl={item.iconDataUrl}
                        brandColor={item.brandColor}
                        onOpen={() => setSelection({ kind: 'installed', id: item.id, mode: 'overview' })}
                        onUse={onUseSkill ? () => onUseSkill(item.name) : undefined}
                        onInspect={() => setSelection({ kind: 'installed', id: item.id, mode: 'files' })}
                        inspectLabel="Browse files"
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}

            {showBuiltinSection && (
              <section className="sw-section" aria-label={uiText("Built-in Rho skills")}>
                <div className="sw-section-head">
                  <button type="button" className="sw-section-toggle" aria-expanded={isSectionOpen('builtin')} onClick={() => toggleSection('builtin')}>
                    <span>{uiText("Built-in Rho")}</span>
                    <span className="sw-section-count">{visibleBuiltin.length}</span>
                    <Icon name="chevron" size={13} />
                  </button>
                </div>
                {isSectionOpen('builtin') && (
                  <ul className="skills-list sw-grid">
                    {visibleBuiltin.map(op => (
                      <CatalogSkillItem
                        key={op.id}
                        name={op.id}
                        displayName={op.presentation?.displayName || op.id}
                        description={op.presentation?.description || op.intent || op.source || ''}
                        layer="builtin"
                        onOpen={() => setSelection({ kind: 'builtin', id: op.id, mode: 'overview' })}
                        onInspect={() => setSelection({ kind: 'builtin', id: op.id, mode: 'files' })}
                        inspectLabel="Inspect source"
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function CatalogSkillItem({
  name,
  displayName,
  description,
  layer,
  iconDataUrl,
  brandColor,
  tag,
  onOpen,
  onUse,
  onInspect,
  inspectLabel = uiText("Inspect files"),
}: {
  name: string;
  displayName: string;
  description: string;
  layer: 'installed' | 'project' | 'builtin';
  iconDataUrl?: string;
  brandColor?: string;
  tag?: { label: string; tone: string };
  onOpen: () => void;
  onUse?: () => void;
  onInspect?: () => void;
  inspectLabel?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);

  return (
    <li className="sw-item-wrap">
      <button type="button" className="skills-row sw-item" onClick={onOpen} title={displayName}>
        <SkillIconBadge name={name} description={description} layer={layer} iconDataUrl={iconDataUrl} brandColor={brandColor} size="md" />
        <span className="sw-item-body">
          <span className="sw-item-title-row">
            <strong>{displayName}</strong>
            {tag && <span className={'sw-item-tag tone-' + tag.tone}>{tag.label}</span>}
          </span>
          {description && <span className="sw-item-desc">{description}</span>}
        </span>
      </button>
      <button
        ref={moreRef}
        type="button"
        className="icon-button sw-item-more"
        aria-label={uiText("Actions for {0}", displayName)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={event => { event.stopPropagation(); setMenuOpen(v => !v); }}
      >
        <Icon name="more-horizontal" size={15} />
      </button>
      <AnchoredPopover
        open={menuOpen}
        anchor={moreRef.current}
        placement="bottom-end"
        sideOffset={4}
        onClose={() => setMenuOpen(false)}
        className="sw-filter-pop"
        role="menu"
        label={uiText("Actions for {0}", displayName)}
      >
        {onUse && (
          <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); onUse(); }}>
            <span><Icon name="chat" size={13} />{uiText("Use in chat")}</span>
          </button>
        )}
        <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); onOpen(); }}>
          <span><Icon name="eye" size={13} />{getLanguage().t.overview}</span>
        </button>
        {onInspect && (
          <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); onInspect(); }}>
            <span><Icon name="folder" size={13} />{inspectLabel}</span>
          </button>
        )}
        <div className="sw-pop-divider" />
        <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); void navigator.clipboard?.writeText(`$${name}`); }}>
          <span><Icon name="copy" size={13} />{uiText("Copy")} <code>${name}</code></span>
        </button>
      </AnchoredPopover>
    </li>
  );
}

/* ============================================================================
   Installed Skill Detail & Package Studio (Overview + Nested Files Tree)
   ============================================================================ */
function InstalledSkillWorkbench({
  client,
  projectId,
  item,
  initialMode,
  initialFile,
  projectMatch,
  onBack,
  onOpenProjectSkill,
  onPath,
  onUseSkill,
}: {
  client: BrowserClient;
  projectId: string;
  item: LocalSkillItem;
  initialMode: 'overview' | 'files';
  initialFile?: string;
  projectMatch?: Summary | null;
  onBack: () => void;
  onOpenProjectSkill?: (name: string) => void;
  onPath?: (path: string) => void;
  onUseSkill?: (name: string) => void;
}) {
  const [mode, setMode] = useState<'overview' | 'files'>(initialMode);
  const [activeFile, setActiveFile] = useState<string>(initialFile ?? 'SKILL.md');
  const [read, setRead] = useState<LocalRead | null>(null);
  const [skillMdBody, setSkillMdBody] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [rawView, setRawView] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);

  const loadFile = (filePath: string) => {
    setLoading(true);
    setProblem('');
    void client.call('agent.skills.read', { projectId, id: item.id, ...(filePath !== 'SKILL.md' ? { file: filePath } : {}) }).then(
      value => {
        setRead(value);
        if (value.activeFile === 'SKILL.md') setSkillMdBody(value.content);
        setLoading(false);
      },
      error => {
        setProblem(failure(error));
        setLoading(false);
      },
    );
  };

  useEffect(() => {
    loadFile(activeFile);
  }, [client, projectId, item.id, activeFile]);

  const files = read?.files ?? [{ path: 'SKILL.md', bytes: item.bytes, kind: 'markdown' as const }];
  const siblingFiles = useMemo(() => {
    const secondary = /^(?:dist|build|out|output|evals)\//i;
    return files
      .filter(f => f.path !== 'SKILL.md')
      .sort((a, b) => {
        const as = secondary.test(a.path) ? 1 : 0;
        const bs = secondary.test(b.path) ? 1 : 0;
        if (as !== bs) return as - bs;
        return a.path.localeCompare(b.path);
      });
  }, [files]);
  const fileCountBadge = `${files.length}${read?.omittedFiles ? '+' : ''}`;
  const treeNodes = useMemo(() => buildSkillTree(files), [files]);
  const prompts = useMemo(
    () => buildStarterPrompts(item.name, item.description, skillMdBody || read?.content, item.defaultPrompt),
    [item.name, item.description, skillMdBody, read?.content, item.defaultPrompt],
  );
  const agentLabels = item.agents.map(localAgentLabel).join(', ');
  const projectStatus = projectMatch ? skillStatus(!!projectMatch.outside, projectMatch.last ?? null) : null;

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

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

        <div className="sw-mode-seg" role="group" aria-label={uiText("Skill view mode")}>
          <button type="button" aria-pressed={mode === 'overview'} onClick={() => setMode('overview')}>
            {getLanguage().t.overview}
          </button>
          <button type="button" aria-pressed={mode === 'files'} onClick={() => setMode('files')}>
            <span>{getLanguage().t.files}</span>
            <em>{fileCountBadge}</em>
          </button>
        </div>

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
            label={uiText("Skill actions")}
          >
            <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); copyText(`$${item.name}`); }}>
              <span><Icon name="copy" size={13} />{uiText("Copy")} <code>${item.name}</code></span>
            </button>
            <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); copyText(`/${item.name}`); }}>
              <span><Icon name="copy" size={13} />{uiText("Copy")} <code>/{item.name}</code></span>
            </button>
            {(skillMdBody || read?.content) && (
              <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); downloadSkillMarkdown(item.name, skillMdBody || read!.content); }}>
                <span><Icon name="download" size={13} />{uiText("Download SKILL.md")}</span>
              </button>
            )}
            {projectMatch && onPath && (
              <button type="button" role="menuitem" className="sw-pop-item" onClick={() => { setMenuOpen(false); onPath(skillPath(projectMatch.name)); }}>
                <span><Icon name="pencil" size={13} />{uiText("Open in Studio editor")}</span>
              </button>
            )}
          </AnchoredPopover>
          {onUseSkill && (
            <button type="button" className="primary sw-cta-pill" title={uiText("Insert into Agent composer without sending")} onClick={() => onUseSkill(item.name)}>
              <Icon name="chat" size={14} />
              <span>{uiText("Use in chat")}</span>
            </button>
          )}
        </div>
      </div>

      {problem && (
        <div className="inline-error" role="alert">
          <p>{problem}</p>
          <button onClick={() => loadFile(activeFile)}>{getLanguage().t.tryAgain}</button>
        </div>
      )}

      {mode === 'overview' ? (
        <div className="sw-overview">
          <header className="sw-hero">
            <div className="sw-hero-id">
              <SkillIconBadge
                name={item.name}
                description={item.description}
                layer={item.scope === 'project' ? 'project' : 'installed'}
                iconDataUrl={item.iconDataUrl}
                brandColor={item.brandColor}
                size="lg"
              />
              <div className="sw-hero-copy">
                <h2 id="skill-title">{item.name}</h2>
                <p className="sw-hero-sub">
                  {item.scope === 'project' ? uiText("Project skill") : item.system ? uiText("Agent system skill") : uiText("Installed locally")} · {agentLabels}
                </p>
              </div>
            </div>
          </header>

          {projectStatus?.tone === 'outside' && projectMatch && (
            <div className="skills-banner tone-outside" role="status">
              <Icon name="info" size={14} />
              <span>{uiText("This project skill was written outside Rho and has no recorded review.")}</span>
              {onOpenProjectSkill && (
                <button type="button" className="small-button skills-review-btn" onClick={() => onOpenProjectSkill(projectMatch.name)}>
                  {uiText("Review in Project")}
                </button>
              )}
            </div>
          )}

          {onUseSkill && (
            <div className="sw-showcase" aria-label={uiText("Try this skill")}>
              {prompts.map(prompt => (
                <button key={prompt} type="button" className="sw-prompt-pill" onClick={() => onUseSkill(item.name)}>
                  <SkillIconBadge
                    name={item.name}
                    description={item.description}
                    layer={item.scope === 'project' ? 'project' : 'installed'}
                    iconDataUrl={item.iconDataUrl}
                    brandColor={item.brandColor}
                    size="xs"
                  />
                  <span className="sw-prompt-skill">{item.name}</span>
                  <span className="sw-prompt-text">{prompt}</span>
                  <span className="sw-prompt-go" aria-hidden="true"><Icon name="chevron" size={12} /></span>
                </button>
              ))}
            </div>
          )}

          {item.description && <p className="sw-lead-desc">{item.description}</p>}

          {siblingFiles.length > 0 && (
            <section className="sw-block" aria-label={uiText("Bundled files")}>
              <div className="sw-block-head">
                <h3>{getLanguage().t.files} <em>{fileCountBadge}</em></h3>
                <button type="button" className="text-button" onClick={() => setMode('files')}>
                  {uiText("Open package browser")}
                </button>
              </div>
              <ul className="sw-bundled-list">
                {siblingFiles.slice(0, 8).map(file => (
                  <li key={file.path}>
                    <button
                      type="button"
                      className="sw-bundled-row"
                      onClick={() => { setActiveFile(file.path); setMode('files'); }}
                    >
                      <Icon name={skillFileIcon(file.kind, file.path)} size={15} />
                      <span className="sw-bundled-path">{file.path}</span>
                      <span className="sw-bundled-size">{size(file.bytes)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {siblingFiles.length > 8 && (
                <button type="button" className="text-button sw-section-more" onClick={() => setMode('files')}>
                  {uiText("View all")} {fileCountBadge} {uiText("files")}
                </button>
              )}
            </section>
          )}

          <section className="sw-block" aria-labelledby="skills-text-title">
            <div className="sw-block-head">
              <h3 id="skills-text-title">{uiText("Instructions")}</h3>
              <button type="button" className="text-button" onClick={() => { setActiveFile('SKILL.md'); setMode('files'); }}>
                {uiText("Inspect SKILL.md")}
              </button>
            </div>
            {loading && !skillMdBody ? (
              <p className="quiet-empty" role="status">{uiText("Reading")} {item.name}…</p>
            ) : (
              <div className="skills-md">
                <AgentMarkdown text={withoutFrontmatter(skillMdBody || read?.content || '', item.name)} streaming={false} />
              </div>
            )}
            {read?.truncated && activeFile === 'SKILL.md' && (
              <p className="skills-note">{uiText("Preview truncated to the first 64 KiB of SKILL.md.")}</p>
            )}
          </section>

          <section className="sw-block" aria-label={uiText("Skill information")}>
            <div className="sw-block-head"><h3>{uiText("Information")}</h3></div>
            <dl className="sw-info-table">
              <dt>{uiText("Invoke")}</dt>
              <dd className="sw-info-code-list"><code>${item.name}</code><code>/{item.name}</code></dd>
              <dt>{uiText("Scope")}</dt>
              <dd>{item.scope === 'project' ? getLanguage().t.projectFolder : item.system ? uiText("User (Agent system)") : uiText("User (local machine)")}</dd>
              <dt>{getLanguage().t.agents}</dt>
              <dd>{agentLabels}</dd>
              <dt>{uiText("Source")}</dt>
              <dd><code>{item.displayPath}</code></dd>
              {item.sources.length > 1 && (
                <>
                  <dt>{uiText("Also in")}</dt>
                  <dd className="sw-info-code-list">
                    {item.sources.slice(1).map(s => <code key={s.displayPath}>{s.displayPath}</code>)}
                  </dd>
                </>
              )}
              <dt>{uiText("Package")}</dt>
              <dd>{files.length} {files.length === 1 ? 'file' : 'files'} · {size(item.bytes)}{read?.omittedFiles ? ` (+${read.omittedFiles} more)` : ''}</dd>
              <dt>{uiText("Updated")}</dt>
              <dd>{when(item.modifiedAt).text}</dd>
            </dl>
          </section>
        </div>
      ) : (
        <div className="sw-studio">
          <aside className="sw-tree-pane" aria-label={uiText("Skill package files")}>
            <div className="sw-tree-head">
              <strong>{getLanguage().t.files}</strong>
              <span>{fileCountBadge}</span>
            </div>
            <div className="sw-tree-scroll">
              <SkillFileTree
                key={item.id}
                nodes={treeNodes}
                activePath={activeFile}
                compactDefault={files.length > 24}
                onSelect={path => { setActiveFile(path); setRawView(false); }}
              />
            </div>
          </aside>

          <div className="sw-editor-pane">
            <div className="sw-editor-toolbar">
              <span className="sw-editor-filepath">
                <Icon name={skillFileIcon(files.find(f => f.path === activeFile)?.kind ?? 'text', activeFile)} size={14} />
                <span>{activeFile}</span>
                {read && <small>{size(read.bytes)}{read.truncated ? ' · truncated' : ''}</small>}
              </span>
              <div className="sw-editor-tools">
                {activeFile.endsWith('.md') && !read?.binary && (
                  <div className="sw-mode-seg" role="group" aria-label={uiText("Markdown view")}>
                    <button type="button" aria-pressed={!rawView} onClick={() => setRawView(false)}>{uiText("Preview")}</button>
                    <button type="button" aria-pressed={rawView} onClick={() => setRawView(true)}>{uiText("Source")}</button>
                  </div>
                )}
                {read && !read.binary && read.content && (
                  <button type="button" className="small-button" onClick={() => copyText(read.content)}>
                    <Icon name={copied ? 'check' : 'copy'} size={13} />
                    <span>{copied ? uiText("Copied") : uiText("Copy")}</span>
                  </button>
                )}
              </div>
            </div>

            {activeFile === 'SKILL.md' && (
              <div className="sw-form-fields">
                <div className="sw-field-row">
                  <span className="sw-field-label">{uiText("Name")}</span>
                  <div className="sw-field-control">
                    <div className="sw-ro-field">{item.name}</div>
                  </div>
                </div>
                <div className="sw-field-row">
                  <span className="sw-field-label">{uiText("Description")}</span>
                  <div className="sw-field-control">
                    <div className="sw-ro-field multiline">{item.description || uiText("No description in SKILL.md frontmatter.")}</div>
                    <div className="sw-field-hint">
                      <span>{uiText("Read-only local installation (")}{item.displayPath})</span>
                      <span>{item.description.length} {uiText("chars")}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="sw-editor-content">
              {loading ? (
                <p className="quiet-empty" role="status">{uiText("Reading")} {activeFile}…</p>
              ) : !read ? null : read.dataUrl ? (
                <div className="sw-asset-preview">
                  <img src={read.dataUrl} alt={activeFile} />
                  <small>{activeFile} · {size(read.bytes)}</small>
                  {read.content && <pre className="sw-code-view" style={{ width: '100%' }}>{read.content}</pre>}
                </div>
              ) : read.binary ? (
                <p className="quiet-empty">{uiText("Binary file (")}{size(read.bytes)}{uiText("). Preview unavailable in text view.")}</p>
              ) : activeFile.endsWith('.md') && !rawView ? (
                <div className="skills-md">
                  <AgentMarkdown
                    text={activeFile === 'SKILL.md' ? withoutFrontmatter(read.content, item.name) : read.content}
                    streaming={false}
                  />
                </div>
              ) : (
                <pre className="sw-code-view">{activeFile === 'SKILL.md' && !rawView ? splitSkillMarkdown(read.content).body : read.content}</pre>
              )}
            </div>
          </div>
        </div>
      )}
    </motion.article>
  );
}

function SkillFileTree({
  nodes,
  activePath,
  onSelect,
  depth = 0,
  compactDefault = false,
}: {
  nodes: readonly SkillTreeNode[];
  activePath: string;
  onSelect: (path: string) => void;
  depth?: number;
  compactDefault?: boolean;
}) {
  const [toggledDirs, setToggledDirs] = useState<Record<string, boolean>>({});
  const secondaryDirs = /^(?:dist|build|out|output|evals)$/i;
  return (
    <ul className="sw-tree-list">
      {nodes.map(node => {
        if (node.kind === 'dir') {
          const containsActive = activePath.startsWith(node.path + '/');
          const defaultOpen = containsActive || (!secondaryDirs.test(node.name) && (!compactDefault || depth === 0));
          const isOpen = toggledDirs[node.path] ?? defaultOpen;
          return (
            <li key={node.path}>
              <button
                type="button"
                className="sw-tree-row"
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                aria-expanded={isOpen}
                onClick={() => setToggledDirs(prev => ({ ...prev, [node.path]: !isOpen }))}
              >
                <span className={'sw-tree-chevron' + (isOpen ? ' open' : '')} aria-hidden="true">
                  <Icon name="chevron" size={11} />
                </span>
                <Icon name="folder" size={13} />
                <span className="sw-tree-label">{node.name}</span>
              </button>
              {isOpen && <SkillFileTree nodes={node.children} activePath={activePath} onSelect={onSelect} depth={depth + 1} compactDefault={compactDefault} />}
            </li>
          );
        }
        return (
          <li key={node.path}>
            <button
              type="button"
              className={'sw-tree-row' + (node.path === activePath ? ' active' : '')}
              style={{ paddingLeft: `${18 + depth * 14}px` }}
              title={`${node.path} · ${size(node.bytes)}`}
              onClick={() => onSelect(node.path)}
            >
              <Icon name={skillFileIcon(node.fileKind, node.path)} size={13} />
              <span className="sw-tree-label">{node.name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ============================================================================
   Project Skill Detail & Visual Editor (with audited skills.change / undo / review)
   ============================================================================ */
function ProjectSkillWorkbench({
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
  const desc = read?.skill?.description ?? summary.description;
  const prompts = useMemo(() => buildStarterPrompts(name, desc, read?.skill?.body), [name, desc, read?.skill?.body]);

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

/* ============================================================================
   Inline Project Skill Visual Creator / Editor (Screenshot 3 — draw-rsi)
   ============================================================================ */
function ProjectSkillEditor({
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

/* ============================================================================
   Built-in Rho Operation Skill Detail (Unified inside main Skills page)
   ============================================================================ */
function BuiltinSkillWorkbench({
  client,
  projectId,
  skill,
  initialMode,
  onBack,
  onUseSkill,
}: {
  client: BrowserClient;
  projectId: string;
  skill: OperationSummary;
  initialMode: 'overview' | 'files';
  onBack: () => void;
  onUseSkill?: (name: string) => void;
}) {
  const [mode, setMode] = useState<'overview' | 'files'>(initialMode);
  const [content, setContent] = useState<string>(skill.content ?? '');
  const [loading, setLoading] = useState(!skill.content);
  const [problem, setProblem] = useState('');
  const [rawView, setRawView] = useState(false);

  useEffect(() => {
    if (skill.content) { setContent(skill.content); setLoading(false); return; }
    let live = true;
    setLoading(true);
    void client.call('skill.read', { projectId, skillId: skill.id, expectedDigest: skill.digest }).then(
      res => { if (live) { setContent(res.content); setLoading(false); } },
      err => { if (live) { setProblem(failure(err)); setLoading(false); } },
    );
    return () => { live = false; };
  }, [client, projectId, skill.id, skill.digest]);

  const displayName = skill.presentation?.displayName || skill.id;
  const desc = skill.presentation?.description || skill.intent || '';
  const files: SkillFileEntry[] = [{ path: 'SKILL.md', bytes: new TextEncoder().encode(content).length, kind: 'markdown' }];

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

        <div className="sw-mode-seg" role="group" aria-label={uiText("Skill view mode")}>
          <button type="button" aria-pressed={mode === 'overview'} onClick={() => setMode('overview')}>{getLanguage().t.overview}</button>
          <button type="button" aria-pressed={mode === 'files'} onClick={() => setMode('files')}>{uiText("Source")}</button>
        </div>

        <div className="sw-detail-actions">
          {content && (
            <button type="button" className="small-button" onClick={() => downloadSkillMarkdown(skill.id, content)}>
              <Icon name="download" size={13} />
              <span>{uiText("Download")}</span>
            </button>
          )}
          {onUseSkill && (
            <button type="button" className="primary sw-cta-pill" onClick={() => onUseSkill(skill.id)}>
              <Icon name="chat" size={14} />
              <span>{uiText("Use in chat")}</span>
            </button>
          )}
        </div>
      </div>

      {problem && <div className="inline-error" role="alert"><p>{problem}</p></div>}

      {mode === 'overview' ? (
        <div className="sw-overview">
          <header className="sw-hero">
            <div className="sw-hero-id">
              <SkillIconBadge name={skill.id} description={desc} layer="builtin" size="lg" />
              <div className="sw-hero-copy">
                <h2 id="skill-title">{displayName}</h2>
                <p className="sw-hero-sub">{uiText("Built-in Rho operation skill · v")}{skill.version} {uiText("· Versioned")}</p>
              </div>
            </div>
          </header>

          {desc && <p className="sw-lead-desc">{desc}</p>}

          <section className="sw-block" aria-labelledby="skills-text-title">
            <div className="sw-block-head"><h3 id="skills-text-title">{uiText("Instructions")}</h3></div>
            {loading ? (
              <p className="quiet-empty" role="status">{uiText("Reading")} {displayName}…</p>
            ) : (
              <div className="skills-md"><AgentMarkdown text={withoutFrontmatter(content, displayName)} streaming={false} /></div>
            )}
          </section>

          <section className="sw-block" aria-label={uiText("Skill information")}>
            <div className="sw-block-head"><h3>{uiText("Information")}</h3></div>
            <dl className="sw-info-table">
              <dt>{uiText("Skill ID")}</dt>
              <dd><code>{skill.id}</code></dd>
              <dt>{uiText("Source")}</dt>
              <dd><code>{skill.source || skill.id}</code></dd>
              <dt>{uiText("Version")}</dt>
              <dd>v{skill.version}</dd>
              {skill.requires && skill.requires.length > 0 && (
                <>
                  <dt>{uiText("Operations")}</dt>
                  <dd className="sw-info-code-list">{skill.requires.map(m => <code key={m}>{m}</code>)}</dd>
                </>
              )}
              {skill.verify && (
                <>
                  <dt>{uiText("Verify")}</dt>
                  <dd><code>{skill.verify.command}</code></dd>
                </>
              )}
              <dt>{uiText("Digest")}</dt>
              <dd><code>{skill.digest.slice(0, 16)}</code></dd>
            </dl>
          </section>
        </div>
      ) : (
        <div className="sw-studio">
          <aside className="sw-tree-pane" aria-label={uiText("Skill package files")}>
            <div className="sw-tree-head"><strong>{getLanguage().t.files}</strong><span>1</span></div>
            <div className="sw-tree-scroll">
              <SkillFileTree nodes={buildSkillTree(files)} activePath="SKILL.md" onSelect={() => {}} />
            </div>
          </aside>
          <div className="sw-editor-pane">
            <div className="sw-editor-toolbar">
              <span className="sw-editor-filepath"><Icon name="document" size={14} /><span>{skill.source || 'SKILL.md'}</span></span>
              <div className="sw-editor-tools">
                <div className="sw-mode-seg" role="group" aria-label={uiText("Markdown view")}>
                  <button type="button" aria-pressed={!rawView} onClick={() => setRawView(false)}>{uiText("Preview")}</button>
                  <button type="button" aria-pressed={rawView} onClick={() => setRawView(true)}>{uiText("Source")}</button>
                </div>
              </div>
            </div>
            <div className="sw-editor-content">
              {rawView ? <pre className="sw-code-view">{content}</pre> : <div className="skills-md"><AgentMarkdown text={withoutFrontmatter(content, displayName)} streaming={false} /></div>}
            </div>
          </div>
        </div>
      )}
    </motion.article>
  );
}

// Honest provenance/review badge for project conventions in `.claude/skills/`.
function skillStatus(outside: boolean, last: { kind: string; by: string; undoneBy?: string | null; evidence?: readonly unknown[] } | null): { label: string; shortLabel: string; tone: 'outside' | 'agent' | 'person' | 'neutral' } | null {
  if (outside || !last) return { label: uiText("Unreviewed outside edit"), shortLabel: uiText("Outside edit"), tone: 'outside' };
  if (last.kind === 'removed' || last.undoneBy) return null;
  if (last.kind === 'outside') return { label: uiText("Unreviewed outside edit"), shortLabel: uiText("Outside edit"), tone: 'outside' };
  if (last.kind === 'reviewed' && last.by === 'browser:local') return { label: uiText("Reviewed by you"), shortLabel: uiText("Reviewed"), tone: 'person' };
  if (last.by === 'browser:local') return { label: uiText("Recorded by you"), shortLabel: uiText("Yours"), tone: 'person' };
  return { label: uiText("Agent-proposed · active"), shortLabel: uiText("Agent · active"), tone: 'agent' };
}

const Twisty = () => <span className="skills-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>;
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const withoutTitle = (body: string, name: string) => body.replace(/^\s*# (.+)\n+/, (line, title: string) => words(title) === words(name) ? '' : line);
const withoutFrontmatter = (text: string, name: string) => withoutTitle(text.replace(/^---[\s\S]*?\n---\n?/, ''), name);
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
