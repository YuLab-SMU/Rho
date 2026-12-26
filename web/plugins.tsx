import { uiText } from './i18n/messages.js';
import { ThirdPartyPlugins } from './extensions.js';
import type { BrowserClient } from '../src/browser.js';
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { CapabilityCatalog, CapabilityPlugin, EntryPresentation } from '../src/browser.js';
import { pluginPresentation, kindText, kindDetail } from './i18n/plugin-copy.js';
import { presentationText } from '@rho-workspace/plugin-contracts/ui-language';
import { pluginEntries, pluginGroups, pluginKinds, pluginMatch, type PluginKind } from '../src/plugin-presentation.js';
import { Icon, type IconName } from './icons.js';
import { PluginMcp, PluginSkill, PluginViews, type LiveContext } from './plugin-entries.js';
import { viewPreview } from './view-previews.js';
import { directionalSlideVariants, easings, RollingNumber, springs, staggerDelay } from './ui/index.js';

const pluginSlide = directionalSlideVariants(28);

function Markers({ presentation }: { presentation?: EntryPresentation }) {
  return <span className="plugin-markers">
    {presentation?.readOnly === true && <span className="plugin-marker">{uiText("Reads")}</span>}
    {presentation?.runsCode === true && <span className="plugin-marker">{uiText("Runs code")}</span>}
  </span>;
}

// A person first needs to know where the tool fits. Protocol names and capability
// counts stay with the individual plugin, including when the user searches for one.
const access: Record<string, string> = {
  get documents() { return uiText("Open a file in Studio"); }, get files() { return uiText("Open Files"); }, get tables() { return uiText("Open a table in Studio"); },
  get charts() { return uiText("In a chart linked to a table"); }, get media() { return uiText("Open an image or PDF"); }, get figures() { return uiText("Notebook and Plots"); },
  get requirements() { return uiText("Package checks through an Agent"); }, get r() { return uiText("Script runs through an Agent"); },
  get annotations() { return uiText("In documents, tables and Review"); }, get agent() { return uiText("Open the Agent panel"); }, get console() { return uiText("Open Terminal in Studio"); },
  get kernel() { return uiText("Open a notebook in Studio"); }, get skills() { return uiText("Open Skills"); },
};

// How a plugin is reached, as chips: the first says whether it has views of its own.
const kindIcons: Record<PluginKind['kind'], IconName> = { ui: 'layout', page: 'overview', mcp: 'tool', skills: 'book', 'claude-code': 'spark', 'mcp-server': 'server', cli: 'prompt' };
export function Kinds({ kinds, detailed = false }: { kinds: PluginKind[]; detailed?: boolean }) {
  return <span className="plugin-kinds">{kinds.map(k => <span key={k.kind} className={'plugin-kind plugin-kind-' + k.kind} title={detailed ? undefined : kindDetail(k)}>
    <Icon name={kindIcons[k.kind]} size={12} stroke={1.8} />{kindText(k.label)}{k.count !== undefined && <span className="plugin-kind-count">{k.count}</span>}{detailed && <span className="plugin-kind-detail">{kindDetail(k)}</span>}
  </span>)}</span>;
}
interface Problem { installed: boolean; title: string; body: string; about?: CapabilityPlugin }
function PluginSymbol({ plugin, size = '' }: { plugin: CapabilityPlugin; size?: string; shared?: boolean }) {
  const icon = plugin.presentation?.icon;
  const content = icon?.text ? <span className="plugin-symbol-text">{icon.text}</span> : icon?.paths ? <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {icon.paths.map((d, index) => <path key={index} d={d} />)}{icon.dots?.map(([cx, cy], index) => <circle key={index} cx={cx} cy={cy} r="1.8" fill="currentColor" stroke="none" />)}
  </svg> : <Icon name="plugins" />;
  return <span className={'plugin-symbol ' + size} aria-hidden="true" style={icon ? ({ '--sym-bg': icon.background, '--sym-fg': icon.color } as CSSProperties) : undefined}>{content}</span>;
}
// A usable plugin shows no state. An unusable one says the first reason and who can change it (U1-06c).
function problem(plugin: CapabilityPlugin, plugins: CapabilityPlugin[], project: string): Problem | null {
  const name = pluginPresentation(plugin).displayName;
  if (!plugin.selected || !plugin.packagePresent) return { installed: false, title: uiText("Not part of this installation"), body: uiText("Rho on this machine was installed without {0}. Reinstall Rho with the full plugin set to add it.", name) };
  const needs = (plugin.requires ?? []).flatMap(id => plugins.filter(p => p.id === id));
  if (plugin.state !== 'available') {
    const missing = needs.find(p => p.state !== 'available'), other = missing ? pluginPresentation(missing).displayName : uiText("another plugin");
    return { installed: true, title: (uiText("Needs") + " ") + other, body: uiText("{0} needs {1}, which isn't part of this installation. Reinstall Rho with the full plugin set to add it.", name, other), about: missing };
  }
  if (!plugin.projectEnabled) return { installed: true, title: (uiText("Off in") + " ") + project, body: uiText("Your Agent can't use {0} in this project. Whoever runs Rho can turn it on for this project.", name) };
  if (!plugin.dependenciesSatisfied) {
    const waiting = needs.find(p => !(p.state === 'available' && p.projectEnabled && p.dependenciesSatisfied)), other = waiting ? pluginPresentation(waiting).displayName : uiText("another plugin");
    return { installed: true, title: (uiText("Waiting for") + " ") + other, body: uiText("{0} needs {1}, which {2} in {3}.", name, other, waiting && !waiting.projectEnabled ? uiText("is off") : uiText("can't be used yet"), project), about: waiting };
  }
  if (plugin.nativeAvailability && plugin.nativeAvailability.state !== 'present') return { installed: true, title: plugin.nativeAvailability.title ? presentationText(plugin.nativeAvailability.title) : uiText("External tool availability is unknown"), body: plugin.nativeAvailability.body ? presentationText(plugin.nativeAvailability.body) : uiText("Whoever runs Rho can check the selected external tool.") };
  return null;
}
function Installed({ problem }: { problem: Problem | null }) {
  return problem?.installed === false ? <span className="plugin-installed absent">{uiText("Not installed")}</span>
    : <span className="plugin-installed"><Icon name="check" size={12} stroke={2} />{uiText("Installed")}</span>;
}

// The Plugins sidebar: all plugins, each built-in plugin, and installed third-party packages.
export function PluginNavigation({ catalog, pluginId, onSelect, thirdParty = [] }: { catalog?: CapabilityCatalog; pluginId: string; onSelect: (id: string) => void; thirdParty?: Array<{ id: string; title: string; enabled: boolean }> }) {
  const plugins = catalog?.plugins ?? [], installed = plugins.filter(p => p.selected && p.packagePresent), absent = plugins.filter(p => !installed.includes(p));
  const row = (plugin: CapabilityPlugin) => <button key={plugin.id} className="nav-row" aria-current={pluginId === plugin.id ? 'page' : undefined} onClick={() => onSelect(plugin.id)}>
    <PluginSymbol plugin={plugin} size="small" /><span className="nav-row-name">{pluginPresentation(plugin).displayName}</span>
  </button>;
  const scrollToThirdParty = (id: string) => {
    onSelect('');
    let tries = 0;
    const seek = () => {
      const target = document.getElementById('third-party-' + id);
      if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (++tries < 14) setTimeout(seek, 50);
    };
    requestAnimationFrame(seek);
  };
  return <>
    <div className="nav-section plugin-nav-header">
      <div className="project-heading"><strong>{uiText("Plugins")}</strong>{catalog && <span>{installed.length} {uiText("built-in")}{thirdParty.length > 0 ? (" " + uiText("· {0} third-party", thirdParty.length)) : ''}</span>}</div>
      <button className="nav-row" aria-current={!pluginId ? 'page' : undefined} onClick={() => onSelect('')}><Icon name="grid" size={16} stroke={1.8} /><span className="nav-row-name">{uiText("All plugins")}</span></button>
    </div>
    {thirdParty.length > 0 && <section className="nav-section" aria-labelledby="nav-third-party">
      <div className="nav-heading"><span className="section-label" id="nav-third-party">{uiText("Third-party")}</span></div>
      <div role="group" aria-labelledby="nav-third-party" className="nav-group">{thirdParty.map(ext => (
        <button key={ext.id} className="nav-row" onClick={() => scrollToThirdParty(ext.id)}>
          <span className="plugin-symbol small ext-nav-mark" aria-hidden="true">{(ext.title || ext.id).trim().charAt(0).toUpperCase() || '?'}</span>
          <span className="nav-row-name">{ext.title}</span>
        </button>
      ))}</div>
    </section>}
    {installed.length > 0 && <section className="nav-section" aria-labelledby="nav-installed">
      <div className="nav-heading"><span className="section-label" id="nav-installed">{uiText("Built-in")}</span></div>
      <div role="group" aria-labelledby="nav-installed" className="nav-group">{installed.map(row)}</div>
    </section>}
    {absent.length > 0 && <section className="nav-section" aria-labelledby="nav-absent">
      <div className="nav-heading"><span className="section-label" id="nav-absent">{uiText("Not installed")}</span></div>
      <div role="group" aria-labelledby="nav-absent" className="nav-group">{absent.map(row)}</div>
    </section>}
  </>;
}

// How the open project uses a plugin, for Information.
function inProject(plugin: CapabilityPlugin, state: Problem | null) {
  if (!plugin.projectEnabled) return { on: false, text: uiText("Off in this project.") };
  if (state) return { on: false, text: (uiText("On, but") + " ") + state.title.charAt(0).toLowerCase() + state.title.slice(1) + '.' };
  return { on: true, text: uiText("On. Each Agent uses the operations its connection grants.") };
}

export function PluginCatalog({ client, projectId, canManage, catalog, project, pluginId, onSelect: setPluginId, back: leave, live }: {
  client: BrowserClient; projectId: string; canManage: boolean; catalog: CapabilityCatalog; project: string; pluginId: string; onSelect: (id: string) => void;
  back?: { label: string; run: () => void }; live?: LiveContext;
}) {
  const [copied, setCopied] = useState<number | null>(null), [copyError, setCopyError] = useState('');
  const [query, setQuery] = useState('');
  const [thirdPartyMatches, setThirdPartyMatches] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const shown = useRef(pluginId), focusCard = useRef('');
  const dir = pluginId && !shown.current ? 1 : !pluginId && shown.current ? -1 : 0;
  const selected = catalog.plugins.find(p => p.id === pluginId);
  // The next page isn't mounted until the exit transition finishes.
  // Restore focus on attachment, unless the person moved elsewhere meanwhile.
  useLayoutEffect(() => {
    setCopied(null); setCopyError('');
    if (!pluginId) focusCard.current = shown.current;
    shown.current = pluginId;
  }, [pluginId]);
  const focusHeading = useCallback((node: HTMLHeadingElement | null) => {
    if (node && document.activeElement === document.body) {
      node.closest('.plugin-detail')?.scrollIntoView({ block: 'start' });
      node.focus({ preventScroll: true });
    }
  }, []);
  async function copy(prompt: string, index: number) {
    setCopyError(''); setCopied(null);
    try { await navigator.clipboard.writeText(prompt); setCopied(index); }
    catch { setCopyError(uiText("Could not copy. Select and copy the prompt text instead.")); }
  }
  const detailView = selected ? (() => {
    const p = pluginPresentation(selected), entries = pluginEntries(catalog, selected.id), state = problem(selected, catalog.plugins, project);
    const use = inProject(selected, state), native = selected.listing?.claudeCode;
    const readSkills = catalog.operations.some(o => o.method === 'skill.read' && o.state === 'available' && o.authorized);
    const jump = (id: string) => { const target = document.getElementById(id); target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'start' }); };
    const needs = p.dependencies ?? (selected.requires ?? []).map(pluginId => ({ pluginId, purpose: '' }));
    return <motion.section
      key={'plugin-' + selected.id}
      className="page-section plugin-page plugin-detail"
      custom={dir || 1}
      variants={pluginSlide}
      initial="enter"
      animate="center"
      exit="exit"
    >
      {/* Below 768 the sidebar is in the drawer, so the page offers its own way back. */}
      {leave ? <button className="plugin-back" onClick={leave.run}>{leave.label}</button> : <button className="plugin-back" onClick={() => setPluginId('')}>{uiText("All plugins")}</button>}
      <header className="plugin-detail-heading">
        <PluginSymbol plugin={selected} size="large" shared />
        <div className="plugin-detail-title">
          <div><h1 ref={focusHeading} tabIndex={-1}>{p.displayName}</h1>{p.tagline && <p className="plugin-tagline">{p.tagline}</p>}</div>
          <Installed problem={state} />
        </div>
      </header>
      {state && <div className="plugin-notice"><strong>{state.title}</strong><p>{state.body}</p>
        {state.about && <button className="plugin-about" onClick={() => setPluginId(state.about!.id)}><PluginSymbol plugin={state.about} size="small" />{uiText("About")} {pluginPresentation(state.about).displayName}</button>}
      </div>}
      {p.description && <p className="plugin-description">{p.description}</p>}
      <nav className="plugin-sections" aria-label={uiText("Plugin entries")}>
        {entries.views.length > 0 && <button onClick={() => jump('plugin-views-title')}>{uiText("Views")} <strong><RollingNumber value={entries.views.length} /></strong></button>}
        {entries.skills.length > 0 && <button onClick={() => jump('plugin-skills-title')}>{uiText("Skills")} <strong><RollingNumber value={entries.skills.length} /></strong></button>}
        {entries.operations.length > 0 && <button onClick={() => jump('plugin-actions-title')}>{uiText("Operations")} <strong><RollingNumber value={entries.operations.length} /></strong></button>}
      </nav>
      <PluginViews entries={entries} note={p.viewNote} live={live} />
      <section className="plugin-entry-section plugin-skills" aria-labelledby="plugin-skills-title">
        <h2 id="plugin-skills-title" tabIndex={-1}>{uiText("Skills")} <span className="plugin-count"><RollingNumber value={entries.skills.length} /></span></h2>
        <p className="plugin-section-note">{uiText("Guidance shipped by this plugin, separate from the Skills your project keeps.")}</p>
        {!entries.skills.length && <p className="plugin-empty">{uiText("No Skill is declared by this plugin.")}</p>}
        <ul>{entries.skills.map(skill => <PluginSkill key={projectId + ':' + skill.id + ':' + skill.digest} skill={skill} client={client} projectId={projectId}
          available={readSkills && (catalog.skills ?? []).some(s => s.id === skill.id && s.digest === skill.digest)} />)}</ul>
        {native && <details className="plugin-native plugin-entry-details"><summary>{uiText("Claude Code integration")}</summary>
          <p>{uiText("This plugin also declares native entries for Claude Code sessions Rho starts.")}</p>
          {native.skills?.map(s => <p key={s.name}><strong>{uiText("Skill /")}{s.name}</strong> · <code>{s.skill}</code><br />{s.description}</p>)}
          {native.hooks?.map((h, i) => <p key={i}><strong>{h.event} {uiText("hook")}</strong> · {h.matcher}<br />{uiText("From")} <code>{selected.package}{h.entry.slice(1)}</code>{h.timeoutSeconds && (" " + uiText("· {0} s timeout", h.timeoutSeconds))}</p>)}
        </details>}
      </section>
      {p.examplePrompts.length > 0 && <section className="plugin-prompts" aria-labelledby="plugin-prompts-title">
        <h2 id="plugin-prompts-title" className="visually-hidden">{uiText("Example prompts")}</h2>
        <ul>{p.examplePrompts.map((prompt, index) => <li key={index}><span>{prompt}</span><button aria-label={(uiText("Copy prompt") + " ") + (index + 1)} onClick={() => void copy(prompt, index)}><Icon name="copy" size={13} stroke={1.7} />{copied === index ? uiText("Copied") : uiText("Copy")}</button></li>)}</ul>
        <p className="plugin-prompts-note">{uiText("Copy one and ask your Agent.")}</p>
        <p className="plugin-copy-status" role="status">{copyError || (copied !== null ? uiText("Prompt copied.") : '')}</p>
      </section>}
      <section className="plugin-entry-section plugin-actions" aria-labelledby="plugin-actions-title">
        <h2 id="plugin-actions-title" tabIndex={-1}>{uiText("Operations")} <span className="plugin-count"><RollingNumber value={entries.operations.length} /></span></h2>
        <p className="plugin-section-note">{uiText("The plugin’s capabilities, grouped by what they do. A connected Agent receives its granted subset.")}</p>
        <ul>{entries.actions.map(entry => <li key={entry.displayName}>
          <span className="plugin-entry-symbol" aria-hidden="true"><Icon name={entry.runsCode ? 'run' : entry.readOnly ? 'eye' : 'prompt'} size={16} stroke={1.7} /></span>
          <span className="plugin-entry-copy"><span className="plugin-entry-name">{presentationText(entry.displayName)}</span>{entry.description && <span className="plugin-entry-description">{presentationText(entry.description)}</span>}
            <span className="plugin-entry-identity">{entry.identities.map(id => <code key={id}>{id} </code>)}</span>
          </span><Markers presentation={entry} />
        </li>)}</ul>
        <PluginMcp catalog={catalog} entries={entries} />
      </section>
      <section className="plugin-information" aria-labelledby="plugin-information-title">
        <h2 id="plugin-information-title">{uiText("Information")}</h2>
        <dl>
          {state?.installed !== false && <><dt>{uiText("In")} {project}</dt><dd className="plugin-use"><span className={'status-dot' + (use.on ? ' live' : '')} />{use.text}</dd></>}
          <dt>{uiText("Reached by")}</dt><dd><Kinds kinds={pluginKinds(selected, entries)} detailed /></dd>
          {needs.length > 0 && <><dt>{uiText("Works with")}</dt><dd className="plugin-needs">{needs.map(({ pluginId, purpose }) => {
            const other = catalog.plugins.find(plugin => plugin.id === pluginId);
            return other && <span className="plugin-dependency" key={pluginId}><button onClick={() => setPluginId(pluginId)}><PluginSymbol plugin={other} size="small" />{pluginPresentation(other).displayName}</button>{purpose && <span>{purpose}</span>}</span>;
          })}</dd></>}
          {p.uses && <><dt>{uiText("Uses")}</dt><dd>{p.uses}</dd></>}
          {p.developer && <><dt>{uiText("Developer")}</dt><dd>{p.developer}</dd></>}
          {p.category && <><dt>{uiText("Category")}</dt><dd>{p.category}</dd></>}
          {selected.version && <><dt>{uiText("Capability version")}</dt><dd>{selected.version}</dd></>}
          {selected.packageVersion && <><dt>{uiText("Package version")}</dt><dd>{selected.packageVersion}</dd></>}
          {p.license && <><dt>{uiText("License")}</dt><dd>{p.license}</dd></>}
          <dt>{uiText("Package")}</dt><dd><code>{selected.package}</code></dd>
          {p.links?.filter(link => { try { return new URL(link.url).protocol === 'https:'; } catch { return false; } }).map(link => <div className="plugin-link-row" key={link.label}><dt>{link.label}</dt><dd><a href={link.url} target="_blank" rel="noreferrer">{link.label}<span aria-hidden="true"> ↗</span></a></dd></div>)}
        </dl>
      </section>
    </motion.section>;
  })() : null;

  const matches = new Map(catalog.plugins.map(p => [p.id, pluginMatch(catalog, p, query, presentationText)]));
  const visible = catalog.plugins.filter(p => matches.get(p.id));
  const exact = visible.filter(p => query.trim() && pluginPresentation(p).displayName.toLowerCase() === query.trim().toLowerCase());
  const other = visible.filter(p => !exact.includes(p));
  const absent = other.filter(p => problem(p, catalog.plugins, project)?.installed === false);
  const catalogView = <motion.section
    key="plugin-catalog"
    className="page-section plugin-page"
    custom={dir || -1}
    variants={pluginSlide}
    initial="enter"
    animate="center"
    exit="exit"
  >
    <header className="plugin-page-heading"><h1>{uiText("Plugins")}</h1><p>{uiText("Choose a tool to see how to use it, what it can access and which actions run code.")}</p></header>
    <div className="plugin-search"><label htmlFor="plugin-search">{uiText("Find a plugin or capability")}</label><input ref={search} id="plugin-search" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={uiText("Try data flow, Markdown, a Skill or an operation name")} maxLength={256} /></div>
    {!visible.length && thirdPartyMatches === 0 && <p className="plugin-empty" role="status">{uiText("No plugins match “")}{query}”. <button onClick={() => { setQuery(''); search.current?.focus(); }}>{uiText("Clear search")}</button></p>}
    {/* Plugins that are not part of this installation form their own group, last. */}
    {[{ category: uiText("Exact match"), plugins: exact }, ...pluginGroups(other.filter(p => !absent.includes(p))), { category: uiText("Not installed"), plugins: absent }].filter(group => group.plugins.length).map(group => <section className="plugin-group" key={group.category}>
      {group.category && <h2>{presentationText(group.category)}</h2>}
      <div className="plugin-grid">{group.plugins.map((plugin, idx) => {
        const p = pluginPresentation(plugin), state = problem(plugin, catalog.plugins, project);

        const match = matches.get(plugin.id);
        const picture = match?.view && viewPreview(match.view.id, match.view.version);
        return <motion.button
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: easings.outExpo, delay: staggerDelay(idx, 0.024, 0.16) }}
          className={'plugin-card' + (state?.installed === false ? ' absent' : '')}
          key={plugin.id}
          ref={element => {
            if (element && focusCard.current === plugin.id) {
              focusCard.current = '';
              if (document.activeElement === document.body) element.focus();
            }
          }}
          onClick={() => setPluginId(plugin.id)}
        >
          <PluginSymbol plugin={plugin} size="large" shared />
          <span className="plugin-card-body">
            <span className="plugin-card-head"><strong>{p.displayName}</strong></span>
            {state ? <span className="plugin-card-state">{state.title}</span> : <span className="plugin-tagline">{p.tagline}</span>}
            {match && match.kind !== 'Plugin' ? <span className="plugin-match">{kindText(match.kind)} · {presentationText(match.label)}</span>
              : !state && access[plugin.id] && <span className="plugin-access">{access[plugin.id]}</span>}
          </span>
          {picture && match?.view ? <span className="plugin-card-figure"><img src={picture.url} alt={presentationText(match.view.displayName) + (" " + uiText("view showing") + " ") + picture.shows} loading="lazy" /></span> : <Icon name="chevron" size={15} />}
        </motion.button>;
      })}</div>
    </section>)}
    {catalog.operations.some(o => o.method === 'extension.list' && o.state === 'available' && o.authorized)
      ? <ThirdPartyPlugins client={client} projectId={projectId} canManage={canManage} query={query} onOpenInStudio={live?.onOpenInStudio} onMatchCount={setThirdPartyMatches} />
      : <p className="plugin-empty">{uiText("Third-party plugin information is not granted to this tab.")}</p>}
  </motion.section>;

  return <AnimatePresence mode="wait" initial={false} custom={dir}>{detailView ?? catalogView}</AnimatePresence>;
}
