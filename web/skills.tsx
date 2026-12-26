import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { Icon, type IconName } from './icons.js';
import { AgentMarkdown } from './markdown.js';
import { failure } from './skills-work.js';
import { ActionButton, easings, RollingNumber, ScrollSnapRail, springs } from './ui/index.js';
import { useLocalAgentSkills, type LocalSkillList } from './composer-skills.js';
import './skills.css';

type OperationSummary = NonNullable<WorkspaceSnapshot['catalog']['skills']>[number];
type ServerSummary = RhoOutput<'kernel.servers'>['servers'][number]['skills'][number] & { server: string };
type ExtensionPlugin = RhoOutput<'extension.list'>['plugins'][number];
type ExtensionDescriptor = RhoOutput<'extension.describe'>;
type ExtensionSkill = ExtensionDescriptor['manifest']['skills'][number];
type ExtensionPackage = { plugin: ExtensionPlugin; descriptor: ExtensionDescriptor };
type ExtensionSummary = { plugin: ExtensionPlugin; descriptor: ExtensionDescriptor; skill: ExtensionSkill };
export type SkillLayer = 'project' | 'operation' | 'server' | 'extension' | 'agent-local';

const layerLabels: Record<SkillLayer, string> = { get project() { return uiText("Project"); }, get operation() { return uiText("Operation"); }, get server() { return uiText("Server"); }, get extension() { return uiText("Extension"); }, 'agent-local': 'Agent-local' };
const layerIcons: Record<SkillLayer, IconName> = { project: 'book', operation: 'tool', server: 'server', extension: 'plugins', 'agent-local': 'spark' };
const layerDescriptions: Record<SkillLayer, string> = {
  get project() { return uiText("Shared, editable journal"); },
  get operation() { return uiText("Versioned runtime guidance"); },
  get server() { return uiText("Observed server files"); },
  get extension() { return uiText("Installed package guidance"); },
  get 'agent-local'() { return uiText("Native Agent loader"); },
};

type UnifiedSkill = {
  key: string;
  layer: SkillLayer;
  title: string;
  name: string;
  description: string;
  owner: string;
  ownerLabel: string;
  mutable: boolean;
  source: string;
  access: { list: string[]; read: string[]; write?: string[] };
  status: string;
  problem?: string | null;
  operation?: OperationSummary;
  server?: ServerSummary;
  extension?: ExtensionSummary;
};

type InventoryState<T> = { value: T | null; loading: boolean; problem: string };
const available = (snapshot: WorkspaceSnapshot, method: string) => snapshot.catalog.operations.some(operation => operation.method === method && operation.state === 'available' && operation.authorized);

function useServerInventory(client: BrowserClient, snapshot: WorkspaceSnapshot) {
  const projectId = snapshot.project.id;
  const enabled = available(snapshot, 'kernel.servers');
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<InventoryState<RhoOutput<'kernel.servers'>>>({ value: null, loading: enabled, problem: '' });
  useEffect(() => {
    let alive = true;
    if (!enabled) { setState({ value: null, loading: false, problem: '' }); return () => { alive = false; }; }
    setState({ value: null, loading: true, problem: '' });
    void client.call('kernel.servers', { projectId }).then(value => { if (alive) setState({ value, loading: false, problem: '' }); }, error => { if (alive) setState({ value: null, loading: false, problem: failure(error) }); });
    return () => { alive = false; };
  }, [client, projectId, enabled, retry]);
  return { ...state, again: () => setRetry(value => value + 1) };
}

function useExtensionInventory(client: BrowserClient, snapshot: WorkspaceSnapshot) {
  const projectId = snapshot.project.id;
  const enabled = available(snapshot, 'extension.list') && available(snapshot, 'extension.describe');
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<InventoryState<ExtensionPackage[]>>({ value: null, loading: enabled, problem: '' });
  useEffect(() => {
    let alive = true;
    if (!enabled) { setState({ value: null, loading: false, problem: '' }); return () => { alive = false; }; }
    setState({ value: null, loading: true, problem: '' });
    void client.call('extension.list', { projectId }).then(async result => {
      const descriptions = await Promise.allSettled(result.plugins.map(plugin => client.call('extension.describe', { projectId, pluginId: plugin.id })));
      const value = descriptions.flatMap((entry, index) => entry.status === 'fulfilled' ? [{ plugin: result.plugins[index]!, descriptor: entry.value }] : []);
      const failed = descriptions.some(entry => entry.status === 'rejected');
      if (alive) setState({ value, loading: false, problem: failed ? uiText("Some installed extensions could not be described.") : '' });
    }, error => { if (alive) setState({ value: null, loading: false, problem: failure(error) }); });
    return () => { alive = false; };
  }, [client, projectId, enabled, retry]);
  return { ...state, again: () => setRetry(value => value + 1) };
}

export function RhoSkillsPage({ client, snapshot, onProjectSkills, onPlugins }: { client: BrowserClient; snapshot: WorkspaceSnapshot; onProjectSkills?: () => void; onPlugins?: () => void }) {
  const servers = useServerInventory(client, snapshot);
  const extensions = useExtensionInventory(client, snapshot);
  const localSkills = useLocalAgentSkills(client, snapshot, true);
  const [query, setQuery] = useState('');
  const [layer, setLayer] = useState<SkillLayer | 'all'>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showing, setShowing] = useState(selectedKey !== null);
  const items = useMemo(() => buildSkillItems(snapshot, servers.value, extensions.value, localSkills.list), [snapshot, servers.value, extensions.value, localSkills.list]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter(item => (layer === 'all' || item.layer === layer) && (!needle || [item.title, item.name, item.description, item.owner, item.ownerLabel, item.source, item.status].join(' ').toLowerCase().includes(needle)));
  }, [items, layer, query]);
  const selected = visible.find(item => item.key === selectedKey) ?? visible[0] ?? null;
  const choose = (key: string) => { setSelectedKey(key); setShowing(true); };
  const loading = servers.loading || extensions.loading;
  const filtered = layer !== 'all' || query.trim().length > 0;

  return <section className="project-page skills-page rho-skills-page" aria-labelledby="rho-skills-title">
    <header className="page-heading skills-page-heading">
      <div>
        <h1 id="rho-skills-title">{uiText("Rho Skills")}</h1>
        <p>{loading ? uiText("Indexing built-in and connected guidance…") : <>{uiText("Built-in operations, server skills and Agent integration ·")} <RollingNumber value={items.length} /> {items.length === 1 ? uiText("entry") : uiText("entries")}</>}</p>
      </div>
      <div className="skills-head-links">
        {onProjectSkills && <button className="small-button" onClick={onProjectSkills}><Icon name="book" size={14} />{uiText("Project Skills")}</button>}
        {onPlugins && <button className="small-button" onClick={onPlugins}><Icon name="plugins" size={14} />{uiText("Plugin Skills")}</button>}
      </div>
    </header>
    <div className="skills-bar">
      <SkillOverview items={items} selected={layer} onSelect={setLayer} visibleLayers={['operation', 'server', 'extension', 'agent-local']} />
      <label className="skills-search">
        <Icon name="search" size={15} />
        <span className="visually-hidden">{uiText("Search Rho Skills")}</span>
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder={uiText("Filter skills…")} />
        {query && <button type="button" className="icon-button skills-search-clear" aria-label={uiText("Clear search")} onClick={() => setQuery('')}><Icon name="close" size={13} /></button>}
      </label>
    </div>
    {(servers.problem || extensions.problem) && <div className="skills-source-note" role="status"><Icon name="info" size={14} /><span>{[servers.problem && uiText("Server inventory: {0}", servers.problem), extensions.problem && uiText("Extension inventory: {0}", extensions.problem)].filter(Boolean).join(' ')}</span><ActionButton className="small-button" loading={loading} loadingLabel={uiText("Retrying…")} onClick={() => { if (servers.problem) servers.again(); if (extensions.problem) extensions.again(); }}>{uiText("Retry sources")}</ActionButton></div>}
    {loading && <p className="skills-index-loading" role="status">{uiText("Reading Server and Extension sources…")}</p>}
    <div className={'skills-layout' + (showing && selected ? ' showing' : '') + (selected ? '' : ' none-yet')}>
      <nav className="skills-index" aria-label={uiText("Rho Skill inventory")}>
        <div className="skills-index-sticky">
          <div className="skills-index-head">
            <h2>{layer === 'all' ? uiText("All skills") : layerLabels[layer]}</h2>
            <span><RollingNumber value={visible.length} />{filtered && <> / {items.length}</>}</span>
          </div>
          {visible.length > 0 ? <ul className="skills-list">{visible.map(item => <li key={item.key}><SkillRow item={item} current={item.key === selected?.key} showLayer={layer === 'all'} onChoose={() => choose(item.key)} /></li>)}</ul>
            : <div className="skills-index-empty"><p>{uiText("No matching skills")}</p>{filtered && <button className="text-button" onClick={() => { setLayer('all'); setQuery(''); }}>{uiText("Reset filter")}</button>}</div>}
        </div>
      </nav>
      {selected ? <SystemSkillDetail key={selected.key} client={client} snapshot={snapshot} item={selected} localSkills={localSkills.list} onProjectSkills={onProjectSkills} onBack={() => setShowing(false)} />
        : <div className="skills-detail-empty rho-grid-crosshair">
            <h2>{uiText("No matching Rho Skills")}</h2>
            <p>{uiText("Try a different keyword or switch back to all sources.")}</p>
            {filtered && <button className="small-button" onClick={() => { setLayer('all'); setQuery(''); }}>{uiText("Show all skills")}</button>}
          </div>}
    </div>
  </section>;
}

// Keep the previous module export available for callers that load the catalog page directly.
export const SkillsPage = RhoSkillsPage;

function buildSkillItems(snapshot: WorkspaceSnapshot, serverInventory: RhoOutput<'kernel.servers'> | null, extensionInventory: ExtensionPackage[] | null, localSkills: LocalSkillList | null): UnifiedSkill[] {
  const operationItems: UnifiedSkill[] = (snapshot.catalog.skills ?? []).filter(operation => (operation.owner ?? 'rho') === 'rho').map(operation => ({
    key: `operation:${operation.owner ?? 'rho'}:${operation.id}@${operation.digest}`, layer: 'operation', title: operation.presentation?.displayName || operation.name || operation.id, name: operation.name || operation.id, description: operation.presentation?.description || operation.intent || '', owner: operation.owner || 'rho', ownerLabel: ownerLabel(snapshot, operation.owner || 'rho'), mutable: false, source: operation.source || operation.id, access: operation.access || { list: ['skill.list'], read: ['skill.read'] }, status: operation.mutable === false ? uiText("Versioned") : uiText("Catalogued"), operation,
  }));
  const serverItems: UnifiedSkill[] = (serverInventory?.servers ?? []).flatMap(server => server.skills.map(skill => ({
    key: `server:${server.server}:${skill.name}`, layer: 'server' as const, title: skill.name, name: skill.name, description: skill.description, owner: skill.owner || server.server, ownerLabel: server.server, mutable: skill.mutable, source: skill.source || skill.path, access: skill.access, status: skill.problem ? uiText("Problem") : skill.status || uiText("Observed"), problem: skill.problem, server: { ...skill, server: server.server },
  })));
  const extensionItems: UnifiedSkill[] = (extensionInventory ?? []).flatMap(({ plugin, descriptor }) => descriptor.manifest.skills.map(skill => ({
    key: `extension:${plugin.id}:${skill.id}@${plugin.digest}`, layer: 'extension' as const, title: skill.title || skill.id, name: skill.id, description: descriptor.manifest.description || plugin.description, owner: plugin.id, ownerLabel: plugin.title || plugin.id, mutable: false, source: `${plugin.id}@${plugin.digest.slice(0, 12)} · ${skill.file}`, access: { list: ['extension.list', 'extension.describe'], read: ['extension.content'] }, status: plugin.enabled ? uiText("Installed") : uiText("Disabled"), problem: plugin.enabled ? null : uiText("This extension is disabled."), extension: { plugin, descriptor, skill },
  })));
  const installedCount = localSkills?.skills.length ?? 0;
  const agentLocal: UnifiedSkill = {
    key: 'agent-local:rho',
    layer: 'agent-local',
    title: uiText("Rho integration & local Agent skills"),
    name: 'rho',
    description: installedCount > 0
      ? uiText("{0} local Agent skills indexed on this machine alongside the Rho integration skill.", installedCount)
      : uiText("Instructions loaded by the connected Agent from its native Skill directory."),
    owner: 'agent',
    ownerLabel: 'Agent',
    mutable: true,
    source: 'skills/rho/SKILL.md',
    access: { list: ['agent.skills.list', 'agent.native'], read: ['agent.skills.read', 'agent.native'], write: ['rho --install-skill'] },
    status: installedCount > 0 ? uiText("{0} indexed", installedCount) : uiText("Native loader"),
  };
  return [...operationItems, ...serverItems, ...extensionItems, agentLocal];
}

function ownerLabel(snapshot: WorkspaceSnapshot, owner: string) {
  if (owner === 'rho') return 'Rho';
  return snapshot.catalog.plugins.find(plugin => plugin.id === owner)?.presentation?.displayName || owner;
}

function SkillOverview({ items, selected, onSelect, visibleLayers = Object.keys(layerLabels) as SkillLayer[] }: { items: UnifiedSkill[]; selected: SkillLayer | 'all'; onSelect: (layer: SkillLayer | 'all') => void; visibleLayers?: SkillLayer[] }) {
  const count = (layer: SkillLayer | 'all') => layer === 'all' ? items.length : items.filter(item => item.layer === layer).length;
  const entries: Array<{ layer: SkillLayer | 'all'; label: string; description: string; count: number }> = [
    { layer: 'all', label: uiText("All"), description: uiText("Every system skill"), count: count('all') },
    ...visibleLayers.map(layer => ({ layer, label: layerLabels[layer], description: layerDescriptions[layer], count: count(layer) })),
  ];
  return <ScrollSnapRail className="skills-layer-pills" role="group" aria-label={uiText("Filter by source layer")}>
    {entries.map(entry => {
      const isSelected = selected === entry.layer;
      const isEmpty = entry.layer !== 'all' && entry.count === 0;
      return <button
        key={entry.layer}
        type="button"
        title={entry.description}
        className={'skills-layer-pill' + (entry.layer !== 'all' ? ' layer-' + entry.layer : '') + (isSelected ? ' selected' : '') + (isEmpty ? ' empty' : '')}
        aria-pressed={isSelected}
        onClick={() => onSelect(entry.layer)}
      >
        {isSelected && <motion.span layoutId="rho-skill-layer-pill" className="skills-layer-pill-bg" transition={springs.pill} aria-hidden="true" />}
        <span className="skills-layer-pill-content">
          <Icon name={entry.layer === 'all' ? 'grid' : layerIcons[entry.layer]} size={13} />
          <span>{entry.label}</span>
          <em><RollingNumber value={entry.count} /></em>
        </span>
      </button>;
    })}
  </ScrollSnapRail>;
}

function SkillRow({ item, current, showLayer, onChoose }: { item: UnifiedSkill; current: boolean; showLayer: boolean; onChoose: () => void }) {
  return <button className={'skills-row layer-' + item.layer} aria-current={current ? 'true' : undefined} onClick={onChoose} title={item.source}>
    {current && <span className="skills-row-bar" aria-hidden="true" />}
    <span className="skills-row-head">
      <span className={'skills-row-icon layer-' + item.layer} aria-hidden="true"><Icon name={layerIcons[item.layer]} size={13} /></span>
      <strong>{item.title}</strong>
      {showLayer && <span className="skills-row-layer">{layerLabels[item.layer]}</span>}
    </span>
    {item.description && <span className="skills-row-desc">{item.description}</span>}
  </button>;
}

function SkillIdentity({ item }: { item: UnifiedSkill }) {
  const digest = item.operation?.digest ?? item.extension?.plugin.digest;
  const sameOwner = item.ownerLabel.toLowerCase() === item.owner.toLowerCase();
  const hasTech = !!(digest || item.access.list.length || item.access.read.length || item.access.write?.length);
  return <section className="skills-identity" aria-label={uiText("Skill identity")}>
    <dl className="skills-metadata">
      <dt>{uiText("Owner")}</dt><dd>{item.ownerLabel}{!sameOwner && <> <code>{item.owner}</code></>}</dd>
      <dt>{uiText("Source")}</dt><dd><code>{item.source}</code></dd>
      {item.server?.path && <><dt>{uiText("Server file")}</dt><dd><code>{item.server.path}</code></dd></>}
    </dl>
    {hasTech && <details className="skills-tech-details">
      <summary><Icon name="chevron" size={11} />{uiText("Technical metadata & access routes")}</summary>
      <dl className="skills-metadata">
        {digest && <><dt>{uiText("Digest")}</dt><dd><code>{digest}</code></dd></>}
        <dt>{uiText("List route")}</dt><dd>{item.access.list.map(method => <code key={method}>{method}</code>)}</dd>
        <dt>{uiText("Read route")}</dt><dd>{item.access.read.map(method => <code key={method}>{method}</code>)}</dd>
        {item.access.write && item.access.write.length > 0 && <><dt>{uiText("Write route")}</dt><dd>{item.access.write.map(method => <code key={method}>{method}</code>)}</dd></>}
      </dl>
    </details>}
  </section>;
}

function SystemSkillDetail({ client, snapshot, item, localSkills, onProjectSkills, onBack }: { client: BrowserClient; snapshot: WorkspaceSnapshot; item: UnifiedSkill; localSkills: LocalSkillList | null; onProjectSkills?: () => void; onBack: () => void }) {
  const projectId = snapshot.project.id;
  const [body, setBody] = useState<string | null>(item.layer === 'operation' ? item.operation?.content ?? null : null);
  const [title, setTitle] = useState(item.title);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(item.layer !== 'agent-local' && !(item.layer === 'operation' && item.operation?.content));
  const version = item.operation?.version ?? item.extension?.plugin.version;
  const mutability = item.mutable ? uiText("Mutable") : uiText("Versioned");
  const read = async () => {
    if (item.layer === 'agent-local') return;
    setLoading(true); setProblem('');
    try {
      if (item.layer === 'server' && item.server) { const value = await client.call('kernel.server.skill', { projectId, server: item.server.server, name: item.server.name }); setBody(value.text); setTitle(value.name); }
      else if (item.layer === 'extension' && item.extension) { const value = await client.call('extension.content', { projectId, pluginId: item.extension.plugin.id, expectedDigest: item.extension.plugin.digest, kind: 'skill', entryId: item.extension.skill.id }); setBody(value.text); setTitle(value.title); }
      else if (item.layer === 'operation' && item.operation) { const value = await client.call('skill.read', { projectId, skillId: item.operation.id, expectedDigest: item.operation.digest }); setBody(value.content); }
    } catch (error) { setProblem(failure(error)); }
    finally { setLoading(false); }
  };
  useEffect(() => { if (item.layer !== 'agent-local' && !(item.layer === 'operation' && item.operation?.content)) void read(); }, [client, projectId, item.key, refreshKey(snapshot, 'skills.changed', 'external')]);
  return <motion.article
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
          <span className={'skills-layer-badge layer-' + item.layer}><Icon name={layerIcons[item.layer]} size={12} />{layerLabels[item.layer]}</span>
          <span className="skills-identity-state">{mutability}</span>
          {item.status && item.status !== mutability && <span className="skills-identity-state">{item.status}</span>}
          {version && <span className="skills-identity-state">v{version}</span>}
        </div>
        <h2 id="skill-title">{title}</h2>
        {item.description && <p>{item.description}</p>}
      </div>
    </header>
    <SkillIdentity item={item} />
    {problem && <div className="inline-error" role="alert"><p>{problem}</p><ActionButton loading={loading} loadingLabel={uiText("Retrying…")} onClick={() => void read()}>{uiText("Try again")}</ActionButton></div>}
    {loading && <p className="quiet-empty" role="status">{uiText("Reading")} {item.title}…</p>}
    {!loading && !problem && item.layer !== 'agent-local' && body && <section className="skills-text" aria-labelledby="skills-text-title"><h3 id="skills-text-title">{uiText("What Agents read")}</h3><div className="skills-md"><AgentMarkdown text={withoutFrontmatter(body, title)} streaming={false} /></div></section>}
    {!loading && !problem && item.layer !== 'agent-local' && !body && <p className="skills-note">{uiText("The metadata is available, but the Skill text was not returned by this source.")}</p>}
    {item.layer === 'operation' && item.operation && <OperationProvenance skill={item.operation} />}
    {item.layer === 'extension' && item.extension && <p className="skills-note">{uiText("This Skill is read from the installed extension digest")} <code>{item.extension.plugin.digest}</code>{uiText(". Read it again after an extension update.")}</p>}
    {item.layer === 'server' && <p className="skills-note">{uiText("The server owns this file. Rho observes its current bytes through Hoploom and does not add project history to it.")}</p>}
    {item.layer === 'agent-local' && <AgentLocalGuide localSkills={localSkills} onOpenSkills={onProjectSkills} />}
  </motion.article>;
}

function OperationProvenance({ skill }: { skill: OperationSummary }) {
  const hasDetails = !!(skill.intent || skill.requires?.length || skill.example || skill.failureRecipes?.length || skill.verify);
  if (!hasDetails) return null;
  return <details className="skills-provenance"><summary><Icon name="chevron" size={11} />{uiText("Requirements and provenance")}</summary>{skill.intent && <p>{skill.intent}</p>}{skill.requires && skill.requires.length > 0 && <p>{uiText("Requires")} {skill.requires.map(method => <code key={method}>{method} </code>)}</p>}{skill.example && <><h3>{uiText("Example operation")}</h3><pre>{JSON.stringify(skill.example, null, 2)}</pre></>}{skill.failureRecipes && skill.failureRecipes.length > 0 && <><h3>{uiText("Failure guidance")}</h3>{skill.failureRecipes.map((recipe, index) => <p key={index}><strong>{recipe.kind}: </strong>{recipe.message} {recipe.next}</p>)}</>}{skill.verify && <><h3>{uiText("Verification command")}</h3><code>{skill.verify.command}</code><p>{skill.verify.description}</p></>}</details>;
}

function AgentLocalGuide({ localSkills, onOpenSkills }: { localSkills: LocalSkillList | null; onOpenSkills?: () => void }) {
  return <section className="skills-native-guide">
    <h3>{uiText("Loaded by your local Agents")}</h3>
    {localSkills ? (
      <>
        <p>{uiText("On this machine, Rho cold-reads your Agent skill directories (read-only) to power")} <code>/</code> {uiText("and")} <code>$</code> {uiText("autocomplete in chat and full previews in the Skills tab. Currently indexed:")} <strong>{localSkills.skills.length}</strong> {localSkills.skills.length === 1 ? uiText("skill") : uiText("skills")} {uiText("across")} {localSkills.scannedDirs.length} {localSkills.scannedDirs.length === 1 ? uiText("directory") : uiText("directories")}.</p>
        {localSkills.scannedDirs.length > 0 && (
          <ul className="skills-dir-list">
            {localSkills.scannedDirs.map(d => (
              <li key={`${d.scope}:${d.agent}:${d.displayPath}`}>
                <code>{d.displayPath}</code>
                <span>{d.count} {d.count === 1 ? uiText("skill") : uiText("skills")}</span>
              </li>
            ))}
          </ul>
        )}
        {onOpenSkills && <div><button type="button" className="small-button" onClick={onOpenSkills}><Icon name="spark" size={14} />{uiText("Browse Installed Agent Skills")}</button></div>}
      </>
    ) : (
      <p>{uiText("Agent-local Skills live in the Agent's native skill directory on the host machine. Narrowed pairing links do not inspect host home folders.")}</p>
    )}
    <pre>rho --install-skill "$HOME/.claude/skills/rho"</pre>
  </section>;
}

function withoutFrontmatter(text: string, title: string) {
  const body = text.replace(/^---[\s\S]*?\n---\n?/, '');
  return withoutTitle(body, title);
}

const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const withoutTitle = (body: string, name: string) => body.replace(/^\s*# (.+)\n+/, (line, title: string) => words(title) === words(name) ? '' : line);
