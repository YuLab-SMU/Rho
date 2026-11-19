import { useEffect, useMemo, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contract.generated.js';
import { when } from './home.js';
import { Icon, type IconName } from './icons.js';
import { AgentMarkdown } from './markdown.js';
import { askCell } from '@rho-workspace/plugin-kernel/ui';
import { didWhat, failure, headline, skillPath, skillTitle, askedSkill, answeredSkill, useAuthor, useSkillList, type Author, type SkillList } from './skills-work.js';
import './skills.css';

type List = SkillList;
type ProjectSummary = List['skills'][number] | List['removed'][number];
type ProjectRead = RhoOutput<'skills.read'>;
type Change = ProjectRead['changes'][number];
type Evidence = Change['evidence'][number];
type Diff = Change['diff'];
type OperationSummary = NonNullable<WorkspaceSnapshot['catalog']['skills']>[number];
type ServerSummary = RhoOutput<'kernel.servers'>['servers'][number]['skills'][number] & { server: string };
type ExtensionPlugin = RhoOutput<'extension.list'>['plugins'][number];
type ExtensionDescriptor = RhoOutput<'extension.describe'>;
type ExtensionSkill = ExtensionDescriptor['manifest']['skills'][number];
type ExtensionPackage = { plugin: ExtensionPlugin; descriptor: ExtensionDescriptor };
type ExtensionSummary = { plugin: ExtensionPlugin; descriptor: ExtensionDescriptor; skill: ExtensionSkill };
export type SkillLayer = 'project' | 'operation' | 'server' | 'extension' | 'agent-local';

export const skillsPageLimits = { changes: 20 };
const subtitleVerb = { recorded: 'changed', removed: 'removed', undone: 'undid a change to', outside: 'changed' } as const;
const layerLabels: Record<SkillLayer, string> = { project: 'Project', operation: 'Operation', server: 'Server', extension: 'Extension', 'agent-local': 'Agent-local' };
const layerIcons: Record<SkillLayer, IconName> = { project: 'book', operation: 'tool', server: 'server', extension: 'plugins', 'agent-local': 'spark' };
const layerDescriptions: Record<SkillLayer, string> = {
  project: 'Shared, editable journal',
  operation: 'Versioned runtime guidance',
  server: 'Observed server files',
  extension: 'Installed package guidance',
  'agent-local': 'Native Agent loader',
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
  project?: ProjectSummary;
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
      if (alive) setState({ value, loading: false, problem: failed ? 'Some installed extensions could not be described.' : '' });
    }, error => { if (alive) setState({ value: null, loading: false, problem: failure(error) }); });
    return () => { alive = false; };
  }, [client, projectId, enabled, retry]);
  return { ...state, again: () => setRetry(value => value + 1) };
}

export function SkillsPage({ client, snapshot, onPath, onConversation, onNotebook }: { client: BrowserClient; snapshot: WorkspaceSnapshot; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void }) {
  const projectId = snapshot.project.id;
  const { list, problem, again: reloadProject } = useSkillList(client, projectId, snapshot.cursor);
  const servers = useServerInventory(client, snapshot);
  const extensions = useExtensionInventory(client, snapshot);
  const author = useAuthor(snapshot);
  const [query, setQuery] = useState('');
  const [layer, setLayer] = useState<SkillLayer | 'all'>('all');
  const asked = askedSkill();
  const [selectedKey, setSelectedKey] = useState<string | null>(asked ? 'project:' + asked : null);
  const [showing, setShowing] = useState(selectedKey !== null);
  useEffect(answeredSkill, []);
  const items = useMemo(() => buildSkillItems(snapshot, list, servers.value, extensions.value), [snapshot, list, servers.value, extensions.value]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter(item => (layer === 'all' || item.layer === layer) && (!needle || [item.title, item.name, item.description, item.owner, item.ownerLabel, item.source, item.status].join(' ').toLowerCase().includes(needle)));
  }, [items, layer, query]);
  const selected = visible.find(item => item.key === selectedKey) ?? visible[0] ?? null;
  const newest = [...(list?.skills ?? []), ...(list?.removed ?? [])].filter(skill => skill.last).sort((a, b) => b.last!.at.localeCompare(a.last!.at))[0] ?? null;
  const choose = (key: string) => { setSelectedKey(key); setShowing(true); };
  const loading = !list && !problem;
  return <section className="project-page skills-page" aria-labelledby="skills-title">
    <header className="page-heading skills-page-heading"><div><h1 id="skills-title">Skills</h1>
      <p>{loading ? 'Indexing the guidance available to this project…' : `${items.length} ${items.length === 1 ? 'entry' : 'entries'} across five Skill layers`}</p>
    </div><span className="skills-index-total">{visible.length} shown</span></header>
    <SkillOverview items={items} newest={newest} selected={layer} onSelect={setLayer} />
    <div className="skills-toolbar">
      <label className="skills-search"><Icon name="search" size={15} /><span className="visually-hidden">Search Skills</span><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by name, owner, source or status" /></label>
      <span className="skills-result-count">{visible.length} {visible.length === 1 ? 'match' : 'matches'}</span>
    </div>
    {problem && <div className="inline-error" role="alert"><p>The project Skills could not be read. {problem}</p><button onClick={() => void reloadProject()}>Try again</button></div>}
    {(servers.problem || extensions.problem) && <div className="skills-source-note" role="status"><Icon name="info" size={14} /><span>{[servers.problem && `Server inventory: ${servers.problem}`, extensions.problem && `Extension inventory: ${extensions.problem}`].filter(Boolean).join(' ')}</span><button onClick={() => { if (servers.problem) servers.again(); if (extensions.problem) extensions.again(); }}>Retry sources</button></div>}
    {loading && <p className="skills-index-loading" role="status">Reading the project Skill journal…</p>}
    {!loading && <div className={'skills-layout' + (showing && selected ? ' showing' : '') + (selected ? '' : ' none-yet')}>
      <nav className="skills-index" aria-label="Skill inventory">
        <div className="skills-index-head"><h2>Inventory</h2><span>{items.length}</span></div>
        {visible.length > 0 ? <ul className="skills-list">{visible.map(item => <li key={item.key}><SkillRow item={item} current={item.key === selected?.key} onChoose={() => choose(item.key)} /></li>)}</ul>
          : <div className="skills-empty"><h2>No matching Skills</h2><p>Try a different search or choose another layer above.</p></div>}
      </nav>
      {selected && <SkillDetail key={selected.key} client={client} snapshot={snapshot} item={selected} author={author} onBack={() => setShowing(false)} onPath={onPath} onConversation={onConversation} onNotebook={onNotebook} onChanged={() => void reloadProject()} />}
    </div>}
  </section>;
}

function buildSkillItems(snapshot: WorkspaceSnapshot, list: SkillList | null, serverInventory: RhoOutput<'kernel.servers'> | null, extensionInventory: ExtensionPackage[] | null): UnifiedSkill[] {
  const projectItems: UnifiedSkill[] = [...(list?.skills ?? []), ...(list?.removed ?? [])].map(project => ({
    key: 'project:' + project.name, layer: 'project', title: skillTitle(project.name), name: project.name, description: project.description, owner: project.owner, ownerLabel: 'Project', mutable: project.mutable, source: project.source, access: project.access, status: project.owner === 'project' && project.last ? 'Journalled' : 'On disk', problem: project.problem, project,
  }));
  const operationItems: UnifiedSkill[] = (snapshot.catalog.skills ?? []).map(operation => ({
    key: `operation:${operation.owner ?? 'rho'}:${operation.id}@${operation.digest}`, layer: 'operation', title: operation.presentation?.displayName || operation.name || operation.id, name: operation.name || operation.id, description: operation.presentation?.description || operation.intent || '', owner: operation.owner || 'rho', ownerLabel: ownerLabel(snapshot, operation.owner || 'rho'), mutable: false, source: operation.source || operation.id, access: operation.access || { list: ['skill.list'], read: ['skill.read'] }, status: operation.mutable === false ? 'Versioned' : 'Catalogued', operation,
  }));
  const serverItems: UnifiedSkill[] = (serverInventory?.servers ?? []).flatMap(server => server.skills.map(skill => ({
    key: `server:${server.server}:${skill.name}`, layer: 'server' as const, title: skill.name, name: skill.name, description: skill.description, owner: skill.owner || server.server, ownerLabel: server.server, mutable: skill.mutable, source: skill.source || skill.path, access: skill.access, status: skill.problem ? 'Problem' : skill.status || 'Observed', problem: skill.problem, server: { ...skill, server: server.server },
  })));
  const extensionItems: UnifiedSkill[] = (extensionInventory ?? []).flatMap(({ plugin, descriptor }) => descriptor.manifest.skills.map(skill => ({
    key: `extension:${plugin.id}:${skill.id}@${plugin.digest}`, layer: 'extension' as const, title: skill.title || skill.id, name: skill.id, description: descriptor.manifest.description || plugin.description, owner: plugin.id, ownerLabel: plugin.title || plugin.id, mutable: false, source: `${plugin.id}@${plugin.digest.slice(0, 12)} · ${skill.file}`, access: { list: ['extension.list', 'extension.describe'], read: ['extension.content'] }, status: plugin.enabled ? 'Installed' : 'Disabled', problem: plugin.enabled ? null : 'This extension is disabled.', extension: { plugin, descriptor, skill },
  })));
  const agentLocal: UnifiedSkill = { key: 'agent-local:rho', layer: 'agent-local', title: 'Rho integration', name: 'rho', description: 'Instructions loaded by the connected Agent from its native Skill directory.', owner: 'agent', ownerLabel: 'Agent', mutable: true, source: 'skills/rho/SKILL.md', access: { list: ['agent.native'], read: ['agent.native'], write: ['rho --install-skill'] }, status: 'Native loader' };
  return [...projectItems, ...operationItems, ...serverItems, ...extensionItems, agentLocal];
}

function ownerLabel(snapshot: WorkspaceSnapshot, owner: string) {
  return snapshot.catalog.plugins.find(plugin => plugin.id === owner)?.presentation?.displayName || owner;
}

function SkillOverview({ items, newest, selected, onSelect }: { items: UnifiedSkill[]; newest: ProjectSummary | null; selected: SkillLayer | 'all'; onSelect: (layer: SkillLayer | 'all') => void }) {
  const count = (layer: SkillLayer | 'all') => layer === 'all' ? items.length : items.filter(item => item.layer === layer).length;
  return <section className="skills-overview" aria-labelledby="skills-overview-title">
    <div className="skills-overview-head"><div><span className="skills-eyebrow">Skill system</span><h2 id="skills-overview-title">Where guidance lives</h2><p>One inventory for project memory, runtime operations, servers, extensions and native Agent instructions.</p></div>
      {newest?.last && <p className="skills-latest">Latest project change · {skillTitle(newest.name)} · {when(newest.last.at).text}</p>}
    </div>
    <div className="skills-layer-cards">
      <LayerCard layer="all" label="All layers" description="Every visible source" count={count('all')} selected={selected === 'all'} onSelect={onSelect} />
      {(Object.keys(layerLabels) as SkillLayer[]).map(layer => <LayerCard key={layer} layer={layer} label={layerLabels[layer]} description={layerDescriptions[layer]} count={count(layer)} selected={selected === layer} onSelect={onSelect} />)}
    </div>
  </section>;
}

function LayerCard({ layer, label, description, count, selected, onSelect }: { layer: SkillLayer | 'all'; label: string; description: string; count: number; selected: boolean; onSelect: (layer: SkillLayer | 'all') => void }) {
  return <button className={'skills-layer-card' + (layer !== 'all' ? ' layer-' + layer : '') + (selected ? ' selected' : '')} aria-pressed={selected} onClick={() => onSelect(layer)}>
    <span className="skills-layer-card-icon"><Icon name={layer === 'all' ? 'grid' : layerIcons[layer]} size={16} /></span><span><strong>{label}<em>{count}</em></strong><small>{description}</small></span>
  </button>;
}

function SkillRow({ item, current, onChoose }: { item: UnifiedSkill; current: boolean; onChoose: () => void }) {
  return <button className={'skills-row layer-' + item.layer} aria-current={current ? 'true' : undefined} onClick={onChoose} title={item.source}>
    <span className="skills-row-head"><Icon name={layerIcons[item.layer]} size={14} /><strong>{item.title}</strong><span className="skills-row-layer">{layerLabels[item.layer]}</span></span>
    {item.description && <span className="skills-row-desc">{item.description}</span>}
    <small>{item.ownerLabel} · {item.status}</small>
  </button>;
}

function SkillDetail({ client, snapshot, item, author, onBack, onPath, onConversation, onNotebook, onChanged }: { client: BrowserClient; snapshot: WorkspaceSnapshot; item: UnifiedSkill; author: (by: string) => Author; onBack: () => void; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void; onChanged: () => void }) {
  if (item.layer === 'project' && item.project) return <ProjectSkillDetail client={client} snapshot={snapshot} item={item} summary={item.project} author={author} onBack={onBack} onPath={onPath} onConversation={onConversation} onNotebook={onNotebook} onChanged={onChanged} />;
  return <SystemSkillDetail client={client} snapshot={snapshot} item={item} onBack={onBack} />;
}

function SkillIdentity({ item }: { item: UnifiedSkill }) {
  return <section className="skills-identity" aria-label="Skill identity">
    <div className="skills-identity-badges"><span className={'skills-layer-badge layer-' + item.layer}><Icon name={layerIcons[item.layer]} size={12} />{layerLabels[item.layer]}</span><span className="skills-identity-state">{item.mutable ? 'Mutable' : 'Versioned'}</span><span className="skills-identity-state">{item.status}</span></div>
    <dl className="skills-metadata"><dt>Owner</dt><dd>{item.ownerLabel} <code>{item.owner}</code></dd><dt>Source</dt><dd><code>{item.source}</code></dd><dt>Read through</dt><dd>{item.access.read.map(method => <code key={method}>{method}</code>)}</dd>{item.access.write && item.access.write.length > 0 && <><dt>Write through</dt><dd>{item.access.write.map(method => <code key={method}>{method}</code>)}</dd></>}{item.server?.path && <><dt>Server file</dt><dd><code>{item.server.path}</code></dd></>}</dl>
  </section>;
}

function ProjectSkillDetail({ client, snapshot, item, summary, author, onBack, onPath, onConversation, onNotebook, onChanged }: { client: BrowserClient; snapshot: WorkspaceSnapshot; item: UnifiedSkill; summary: ProjectSummary; author: (by: string) => Author; onBack: () => void; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void; onChanged: () => void }) {
  const projectId = snapshot.project.id;
  const name = summary.name;
  const [read, setRead] = useState<ProjectRead | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [undoProblem, setUndoProblem] = useState('');
  const again = () => client.call('skills.read', { projectId, name, limit: skillsPageLimits.changes }).then(value => { setRead(value); setProblem(''); }, error => setProblem(failure(error)));
  useEffect(() => { void again(); }, [client, projectId, name, snapshot.cursor]);
  const [newest, ...earlier] = read?.changes ?? [];
  const undoable = !!newest && newest.kind !== 'outside' && !newest.undoneBy && !read?.outside;
  async function undo(change: Change) {
    setBusy(true); setUndoProblem('');
    try { await client.call('skills.undo', { projectId, name, change: change.id, changeId: 'undo-' + change.id + '-' + Date.now().toString(36) }); onChanged(); await again(); }
    catch (error) { setUndoProblem(failure(error)); }
    finally { setBusy(false); }
  }
  const who = (change: Change) => { const a = author(change.by); const text = didWhat(change, a.name); return a.conversationId ? <button className="text-button skills-who" onClick={() => onConversation(a.conversationId!)} title="Open the conversation">{text}</button> : text; };
  const conversations = new Set((snapshot.conversations ?? []).map(c => c.conversationId));
  const evidence = (e: Evidence) => <EvidenceChip key={e.kind + e.ref} evidence={e} known={conversations.has(e.ref)} onPath={onPath} onConversation={onConversation} onNotebook={onNotebook} />;
  return <article className="skills-detail" aria-labelledby="skill-title"><button className="text-button skills-back" onClick={onBack}><Icon name="back" size={14} />All skills</button>
    <header className="skills-detail-head"><div><div className="skills-detail-kicker"><span className="skills-layer-badge layer-project"><Icon name="book" size={12} />Project</span><span>{item.source}</span></div><h2 id="skill-title">{item.title}</h2>{(read?.skill?.description ?? summary.description) && <p>{read?.skill?.description ?? summary.description}</p>}</div>{read?.skill && <button onClick={() => onPath(skillPath(name))} title={skillPath(name)}><Icon name="document" size={15} />Edit the file</button>}</header>
    <SkillIdentity item={item} />
    {problem && <div className="inline-error" role="alert"><p>{problem}</p><button onClick={() => void again()}>Try again</button></div>}
    {!read && !problem && <p className="quiet-empty" role="status">Reading {item.title}…</p>}
    {summary.problem && <p className="skills-note" role="status">{summary.problem}</p>}
    {read?.outside && (read.outside.since === null && !newest ? <p className="skills-note" role="status">Written outside Rho. Agents read it as it is. Rho records its changes from the first one made here.</p> : <section className="skills-change outside" aria-label="Changed outside Rho"><p className="skills-change-reason">Changed outside Rho since the last recorded change</p><p className="skills-change-meta"><Counts added={read.outside.added} removed={read.outside.removed} /> · Agents read it as it is now</p><DiffLines diff={read.outside.diff} /></section>)}
    {newest && <section className={'skills-change newest' + (newest.undoneBy ? ' undone' : '')} aria-label="Newest change"><p className="skills-change-reason">{headline(newest)}</p><p className="skills-change-meta">{who(newest)} · {when(newest.at).text} · <Counts added={newest.added} removed={newest.removed} /></p>{newest.evidence.length > 0 && <div className="skills-evidence">{newest.evidence.map(evidence)}</div>}<ChangeDiff change={newest}/>{(undoable || undoProblem) && <div className="skills-change-actions">{undoable && <button onClick={() => void undo(newest)} disabled={busy}>{busy ? 'Undoing…' : newest.kind === 'removed' ? 'Bring it back' : 'Undo this change'}</button>}{undoProblem && <p role="alert">{undoProblem}</p>}</div>}</section>}
    {read?.skill ? <section className="skills-text" aria-labelledby="skills-text-title"><h3 id="skills-text-title">What Agents read</h3><AgentMarkdown text={withoutTitle(read.skill.body, name)} streaming={false}/></section> : read && <p className="skills-note">This Skill was removed. Its changes are kept below.</p>}
    {earlier.length > 0 && <section className="skills-history" aria-labelledby="skills-history-title"><h3 id="skills-history-title">Earlier changes</h3><ol>{earlier.map(change => <li key={change.id} className={change.undoneBy ? 'undone' : undefined}><details><summary><Twisty/><span className="skills-history-reason">{headline(change)}</span><small>{didWhat(change, author(change.by).name)} · {when(change.at).text}{change.undoneBy ? ' · undone' : ''}</small><Counts added={change.added} removed={change.removed}/></summary>{change.evidence.length > 0 && <div className="skills-evidence">{change.evidence.map(evidence)}</div>}<ChangeDiff change={change}/></details></li>)}</ol>{(read?.omitted ?? 0) > 0 && <p className="quiet-empty">{read!.omitted} older {read!.omitted === 1 ? 'change' : 'changes'} kept</p>}</section>}
  </article>;
}

function SystemSkillDetail({ client, snapshot, item, onBack }: { client: BrowserClient; snapshot: WorkspaceSnapshot; item: UnifiedSkill; onBack: () => void }) {
  const projectId = snapshot.project.id;
  const [body, setBody] = useState<string | null>(item.layer === 'operation' ? item.operation?.content ?? null : null);
  const [title, setTitle] = useState(item.title);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(item.layer !== 'agent-local' && !(item.layer === 'operation' && item.operation?.content));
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
  useEffect(() => { if (item.layer !== 'agent-local' && !(item.layer === 'operation' && item.operation?.content)) void read(); }, [client, projectId, item.key, snapshot.cursor]);
  return <article className="skills-detail" aria-labelledby="skill-title"><button className="text-button skills-back" onClick={onBack}><Icon name="back" size={14}/>All skills</button>
    <header className="skills-detail-head"><div><div className="skills-detail-kicker"><span className={'skills-layer-badge layer-' + item.layer}><Icon name={layerIcons[item.layer]} size={12}/>{layerLabels[item.layer]}</span><span>{item.ownerLabel}</span></div><h2 id="skill-title">{title}</h2>{item.description && <p>{item.description}</p>}</div></header>
    <SkillIdentity item={item}/>
    {problem && <div className="inline-error" role="alert"><p>{problem}</p><button onClick={() => void read()}>Try again</button></div>}
    {loading && <p className="quiet-empty" role="status">Reading {item.title}…</p>}
    {!loading && !problem && item.layer !== 'agent-local' && body && <section className="skills-text" aria-labelledby="skills-text-title"><h3 id="skills-text-title">What Agents read</h3><AgentMarkdown text={withoutFrontmatter(body, title)} streaming={false}/></section>}
    {!loading && !problem && item.layer !== 'agent-local' && !body && <p className="skills-note">The metadata is available, but the Skill text was not returned by this source.</p>}
    {item.layer === 'operation' && item.operation && <OperationProvenance skill={item.operation}/>} {item.layer === 'extension' && item.extension && <p className="skills-note">This Skill is read from the installed extension digest <code>{item.extension.plugin.digest}</code>. Read it again after an extension update.</p>} {item.layer === 'server' && <p className="skills-note">The server owns this file. Rho observes its current bytes through serverctl and does not add project history to it.</p>} {item.layer === 'agent-local' && <AgentLocalGuide/>}
  </article>;
}

function OperationProvenance({ skill }: { skill: OperationSummary }) {
  const hasDetails = !!(skill.intent || skill.requires?.length || skill.example || skill.failureRecipes?.length || skill.verify);
  if (!hasDetails) return null;
  return <details className="skills-provenance"><summary>Requirements and provenance</summary>{skill.intent && <p>{skill.intent}</p>}{skill.requires && skill.requires.length > 0 && <p>Requires {skill.requires.map(method => <code key={method}>{method} </code>)}</p>}{skill.example && <><h3>Example operation</h3><pre>{JSON.stringify(skill.example, null, 2)}</pre></>}{skill.failureRecipes && skill.failureRecipes.length > 0 && <><h3>Failure guidance</h3>{skill.failureRecipes.map((recipe, index) => <p key={index}><strong>{recipe.kind}: </strong>{recipe.message} {recipe.next}</p>)}</>}{skill.verify && <><h3>Verification command</h3><code>{skill.verify.command}</code><p>{skill.verify.description}</p></>}</details>;
}

function AgentLocalGuide() {
  return <section className="skills-native-guide"><h3>Loaded by the Agent</h3><p>Agent-local Skills live in the Agent's native skill directory. Rho can show the install contract here, but it cannot inspect or edit those local folders through the browser connection.</p><pre>rho --install-skill "$HOME/.claude/skills/rho"</pre></section>;
}

function withoutFrontmatter(text: string, title: string) {
  const body = text.replace(/^---[\s\S]*?\n---\n?/, '');
  return withoutTitle(body, title);
}

const Twisty = () => <span className="skills-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2}/></span>;
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const withoutTitle = (body: string, name: string) => body.replace(/^\s*# (.+)\n+/, (line, title: string) => words(title) === words(name) ? '' : line);
const Counts = ({ added, removed }: { added: number; removed: number }) => <span className="skills-counts" aria-label={`${added} lines added, ${removed} removed`}><span className="added">+{added}</span> <span className="removed">−{removed}</span></span>;
function ChangeDiff({ change }: { change: Change }) { if (change.before !== null && change.after !== null) return <DiffLines diff={change.diff}/>; return <details className="skills-removed-text"><summary><Twisty/>{change.after === null ? 'The text it removed' : 'The text it wrote'}</summary><DiffLines diff={change.diff}/></details>; }
function DiffLines({ diff }: { diff: Diff }) { if (!diff.lines.length) return null; return <div className="skills-diff" role="group" aria-label="What changed">{diff.lines.map((line, index) => line.op === '…' ? <div key={index} className="fold">{line.text} unchanged {line.text === '1' ? 'line' : 'lines'}</div> : <div key={index} className={line.op === '+' ? 'add' : line.op === '-' ? 'del' : 'keep'}><span aria-hidden="true">{line.op}</span>{line.text || ' '}</div>)}{diff.cut && <div className="fold">The rest is not shown</div>}</div>; }
function EvidenceChip({ evidence, known, onPath, onConversation, onNotebook }: { evidence: Evidence; known: boolean; onPath: (path: string) => void; onConversation: (id: string) => void; onNotebook: () => void }) { const label = evidence.label || evidence.ref; if (evidence.kind === 'cell') return <button className="skills-chip" onClick={() => { askCell(evidence.ref); onNotebook(); }} title="Open the cell in the Notebook"><Icon name="code" size={13}/>{label}</button>; if (evidence.kind === 'file') return <button className="skills-chip" onClick={() => onPath(evidence.ref)} title={evidence.ref}><Icon name="file" size={13}/>{label}</button>; if (evidence.kind === 'conversation' && known) return <button className="skills-chip" onClick={() => onConversation(evidence.ref)}><Icon name="prompt" size={13}/>{evidence.label || 'The conversation'}</button>; return <span className="skills-chip quiet" title={evidence.kind === 'note' ? undefined : evidence.ref}>{evidence.kind === 'note' ? '“' + label.trim().replace(/^['“'‘]+|["”'’]+$/g, '') + '”' : label}</span>; }
