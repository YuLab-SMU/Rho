import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { Icon } from './icons.js';
import { skillPath, skillTitle, askedSkill, answeredSkill, useAuthor, useSkillList } from './skills-work.js';
import { AnchoredPopover, RollingNumber } from './ui/index.js';
import { localAgentLabel } from './composer-autocomplete.js';
import { useLocalAgentSkills } from './composer-skills.js';
import { SkillIconBadge } from './skill-visuals.js';
import { InstalledSkillWorkbench } from './skills/installed.js';
import { ProjectSkillWorkbench, ProjectSkillEditor } from './skills/project.js';
import { BuiltinSkillWorkbench } from './skills/builtin.js';
import { type OperationSummary, skillStatus, Twisty } from './skills/shared.js';

import './skills.css';
import './skills-workbench.css';
export { skillsPageLimits } from './skills/project.js';

type CatalogTab = 'all' | 'installed' | 'project' | 'builtin';
type ActiveSelection =
  | { kind: 'installed'; id: string; mode?: 'overview' | 'files'; file?: string }
  | { kind: 'project'; name: string; mode?: 'overview' | 'edit' }
  | { kind: 'builtin'; id: string; mode?: 'overview' | 'files' }
  | { kind: 'create-project' };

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
