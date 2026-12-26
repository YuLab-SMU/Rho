import { getLanguage } from './i18n/index.js';
import { extensionText, uiText } from './i18n/messages.js';
import { useEffect, useRef, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { Icon } from './icons.js';
import type { extensionDirectory } from '../src/extension-directory.js';
import type { InstalledExtension } from '../src/extensions.js';
import { runtimeExtensionProps } from '../src/extension-view.js';
import type { ExtensionMarket } from '../src/extension-markets.js';
import { ExtensionMarkets } from './extension-markets.js';
import { buildIframeVisualProbeSnippet, registerVisualFrameProbe, type VisualFrameProbeResult } from './visual-bridge.js';

// Keep only a short view-mode name and bounded in-memory UI state in this browser client.
// No persisted plugin data, grants or operations. Oldest entries are evicted past limits.
const modes = new WeakMap<BrowserClient, Map<string, string>>();
const viewStates = new WeakMap<BrowserClient, Map<string, string>>();
const pendingSources = new Map<string, string>();
const MAX_VIEW_STATES = 16;
const MAX_VIEW_STATE_BYTES = 64 * 1024;

export function setPendingExtensionSource(pluginId: string, source: string) {
  pendingSources.set(pluginId, source);
}

function resolvedHostTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.rhoScheme === 'dark' ? 'dark' : 'light';
}

// The frame shares no origin, storage or credentials with the application. Its
// only application entry is its own plugin's declared operations at this digest.
export function ExtensionView({ client, projectId, plugin, viewId }: { client: BrowserClient; projectId: string; plugin: InstalledExtension; viewId: string }) {
  const frame = useRef<HTMLIFrameElement>(null), [html, setHtml] = useState(''), [error, setError] = useState(''), [attempt, retry] = useState(0);
  // The frame follows the page's own height, within bounds, so a short page is not a tall white box.
  const [height, setHeight] = useState(360);
  useEffect(() => {
    let alive = true; setError(''); setHtml('');
    client.call('extension.content', { projectId, pluginId: plugin.id, expectedDigest: plugin.digest, kind: 'view', entryId: viewId }).then(result => { if (alive) setHtml(result.text as string); }).catch(e => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [client, projectId, plugin.id, plugin.digest, viewId, attempt]);
  useEffect(() => {
    if (!html) return;
    // Reattaching a detached pane creates a fresh frame window. Send the page once
    // to each fresh window, and never route replies from the old instance to it.
    const token = crypto.randomUUID(); let active = true, initialized: Window | null = null, pending = 0;
    const visualProbes = new Map<string, (report: VisualFrameProbeResult) => void>();
    const probeSnippet = buildIframeVisualProbeSnippet(JSON.stringify(token));
    const modeKey = JSON.stringify([projectId, plugin.id, plugin.digest, viewId]);
    const mode = () => JSON.stringify(modes.get(client)?.get(modeKey) ?? '');
    const savedState = () => viewStates.get(client)?.get(modeKey) ?? 'null';
    const takeInitialSource = () => {
      const value = pendingSources.get(plugin.id);
      if (value) pendingSources.delete(plugin.id);
      return JSON.stringify(value ?? '');
    };
    const currentTheme = () => JSON.stringify(resolvedHostTheme());
    const bridge = () => `<script>(()=>{const token=${JSON.stringify(token)},waiting=new Map();let next=0;const applyTheme=t=>{document.documentElement.dataset.rhoTheme=t;if(window.rho)window.rho.theme=t;window.dispatchEvent(new CustomEvent('rho-theme-change',{detail:t}))};const initialTheme=${currentTheme()},language=${JSON.stringify(getLanguage().language)};document.documentElement.dataset.rhoTheme=initialTheme;document.documentElement.lang=language;window.rho={theme:initialTheme,language,viewMode:${mode()},savedState:${savedState()},initialSource:${takeInitialSource()},rememberMode:value=>parent.postMessage({type:'rho-view-mode',token,value},'*'),rememberState:value=>{try{const json=JSON.stringify(value);if(json&&json.length<=${MAX_VIEW_STATE_BYTES})parent.postMessage({type:'rho-view-state',token,value:json},'*')}catch{}},call:(operation,input={},changeId=crypto.randomUUID())=>new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>{waiting.delete(id);reject(new Error('No reply received. Keep changeId '+changeId+' and observe the original invocation.'))},60000);waiting.set(id,{resolve,reject,timer});parent.postMessage({type:'rho-plugin-call',token,id,operation,input,changeId},'*')})};addEventListener('keydown',event=>{if((event.metaKey||event.ctrlKey)&&!event.altKey&&event.key.toLowerCase()==='k'){event.preventDefault();parent.postMessage({type:'rho-open-commands',token},'*')}});addEventListener('message',event=>{if(event.source!==parent||event.data?.token!==token)return;if(event.data?.type==='rho-language'){const next=event.data.language;if((next==='zh-CN'||next==='en')&&window.rho.language!==next){document.documentElement.lang=window.rho.language=next;window.dispatchEvent(new CustomEvent('rho-language-change',{detail:next}))}return}if(event.data?.type==='rho-theme'&&(event.data.theme==='dark'||event.data.theme==='light')){applyTheme(event.data.theme);return}if(event.data?.type!=='rho-plugin-reply')return;const p=waiting.get(event.data.id);if(!p)return;waiting.delete(event.data.id);clearTimeout(p.timer);event.data.error?p.reject(new Error(event.data.error)):p.resolve(event.data.value)});const size=()=>parent.postMessage({type:'rho-plugin-size',token,height:document.documentElement.scrollHeight},'*');addEventListener('load',size);new ResizeObserver(size).observe(document.documentElement);${probeSnippet}})();<\/script>`;
    const preferences = new MutationObserver(changes => {
      if (!active || !initialized || !frame.current?.contentWindow) return;
      const child = frame.current.contentWindow;
      if (changes.some(change => change.attributeName === 'lang'))
        child.postMessage({ type: 'rho-language', token, language: getLanguage().language }, '*');
      if (changes.some(change => change.attributeName === 'data-rho-scheme'))
        child.postMessage({ type: 'rho-theme', token, theme: resolvedHostTheme() }, '*');
    });
    if (typeof document !== 'undefined') {
      preferences.observe(document.documentElement, { attributes: true, attributeFilter: ['data-rho-scheme', 'lang'] });
    }
    const unregisterProbe = registerVisualFrameProbe(frame.current, (timeoutMs: number) => new Promise<VisualFrameProbeResult>(resolve => {
      if (!active || !frame.current?.contentWindow || !initialized) { resolve({ state: 'unbridged' }); return; }
      const probeId = crypto.randomUUID();
      const timer = window.setTimeout(() => { visualProbes.delete(probeId); resolve({ state: 'timeout' }); }, timeoutMs);
      visualProbes.set(probeId, report => { window.clearTimeout(timer); resolve(report); });
      frame.current.contentWindow.postMessage({ type: 'rho-visual-probe', token, probeId }, '*');
    }));
    const message = async (event: MessageEvent) => {
      if (!active || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'rho-html-ready' && initialized !== event.source) { initialized = frame.current.contentWindow; frame.current?.contentWindow?.postMessage({ type: 'rho-html-page', html: /<head[\s>]/i.test(html) ? html.replace(/<head[^>]*>/i, match => match + bridge()) : bridge() + html }, '*'); return; }
      const data = event.data;
      if (data?.type === 'rho-open-commands' && data.token === token) {
        window.dispatchEvent(new CustomEvent('rho-open-commands'));
        return;
      }
      if (data?.type === 'rho-view-mode' && data.token === token && typeof data.value === 'string' && /^[a-z0-9_-]{1,48}$/i.test(data.value)) {
        const saved = modes.get(client) ?? new Map<string, string>();
        saved.delete(modeKey); saved.set(modeKey, data.value);
        if (saved.size > 32) saved.delete(saved.keys().next().value!);
        modes.set(client, saved);
        return;
      }
      if (data?.type === 'rho-view-state' && data.token === token && typeof data.value === 'string' && data.value.length <= MAX_VIEW_STATE_BYTES) {
        const saved = viewStates.get(client) ?? new Map<string, string>();
        saved.delete(modeKey); saved.set(modeKey, data.value);
        if (saved.size > MAX_VIEW_STATES) saved.delete(saved.keys().next().value!);
        viewStates.set(client, saved);
        return;
      }
      if (data?.type === 'rho-visual-report' && data.token === token && typeof data.probeId === 'string') {
        const done = visualProbes.get(data.probeId);
        if (done) { visualProbes.delete(data.probeId); done(data.report ?? { state: 'ok' }); }
        return;
      }
      if (data?.type === 'rho-plugin-size' && data.token === token) { const wanted = Math.ceil(Number(data.height)); if (Number.isFinite(wanted)) setHeight(Math.min(900, Math.max(200, wanted))); return; }
      if (data?.type !== 'rho-plugin-call' || data.token !== token) return;
      const reply = (result: object) => { if (active && event.source === frame.current?.contentWindow) frame.current?.contentWindow?.postMessage({ type: 'rho-plugin-reply', token, id: data.id, ...result }, '*'); };
      if (pending >= 4) { reply({ error: uiText("This view already has four pending calls. Wait for one to finish.") }); return; }
      pending++;
      try { const value = await client.call('extension.call', { projectId, pluginId: plugin.id, expectedDigest: plugin.digest, operation: data.operation, input: data.input, changeId: data.changeId }); reply({ value }); }
      catch (e) { reply({ error: e instanceof Error ? e.message : String(e) }); }
      finally { pending--; }
    };
    window.addEventListener('message', message); return () => { active = false; preferences.disconnect(); unregisterProbe(); visualProbes.clear(); window.removeEventListener('message', message); };
  }, [html, client, projectId, plugin.id, plugin.digest, attempt]);
  return <div className="extension-view">{error ? <p role="alert">{error} <button onClick={() => retry(x => x + 1)}>{uiText("Retry")}</button></p> : !html ? <p role="status">{uiText("Opening plugin…")}</p> : <iframe key={attempt + ':' + plugin.digest} ref={frame} title={extensionText(plugin.id, plugin.title)} src="/extension-frame.html" sandbox="allow-scripts allow-forms" style={{ height }} />}</div>;
}

// A Studio composition stores the package identity, then resolves the current descriptor before
// asking for HTML. An update, disable or removal therefore leaves the layout readable and gives the
// person a digest-bound recovery message instead of silently opening a different package.
export function RuntimeExtensionView({ client, projectId, view }: { client: BrowserClient; projectId: string; view: { props: Record<string, unknown> } }) {
  const [plugin, setPlugin] = useState<InstalledExtension | null>(null), [error, setError] = useState(''), [attempt, retry] = useState(0);
  const props = view.props;
  useEffect(() => {
    let alive = true; setPlugin(null); setError('');
    if (!runtimeExtensionProps(props)) { setError(uiText("This Studio view has an invalid runtime plugin reference.")); return () => { alive = false; }; }
    client.call('extension.describe', { projectId, pluginId: props.pluginId }).then(result => {
      const described = result as unknown as InstalledExtension;
      if (described.digest !== props.expectedDigest) throw new Error(uiText("This plugin was updated after the layout saved it. Read Plugins and reopen the view at the new digest."));
      if (!described.enabled) throw new Error(uiText("This plugin is disabled. Enable it from Plugins, then retry this view."));
      if (!described.manifest.views.some(entry => entry.id === props.entryId)) throw new Error(uiText("This plugin view entry is no longer installed. Reopen it from Plugins."));
      if (alive) setPlugin(described);
    }).catch(error => { if (alive) setError(error instanceof Error ? error.message : String(error)); });
    return () => { alive = false; };
  }, [client, projectId, props.pluginId, props.expectedDigest, props.entryId, attempt]);
  if (error) return <section className="extension-view extension-view-unavailable" role="status"><p>{error}</p><button onClick={() => retry(value => value + 1)}>{uiText("Retry")}</button></section>;
  if (!plugin || !runtimeExtensionProps(props)) return <p className="extension-view-status" role="status">{uiText("Opening plugin…")}</p>;
  return <section className="runtime-extension-view"><div className="runtime-extension-toolbar"><span title={uiText("Verified package digest {0}", plugin.digest)}>{extensionText(plugin.id, plugin.title)} · <code>{plugin.digest.slice(0, 10)}</code></span><button className="small-button" aria-label={uiText("Reload plugin view")} onClick={() => retry(value => value + 1)}><Icon name="refresh" size={13} />{uiText("Reload")}</button></div><ExtensionView key={plugin.digest + ':' + props.entryId} client={client} projectId={projectId} plugin={plugin} viewId={props.entryId} /></section>;
}

export function ThirdPartyPlugins({ client, projectId, canManage, query = '', onOpenInStudio, onMatchCount }: { client: BrowserClient; projectId: string; canManage: boolean; query?: string; onOpenInStudio?: (pluginId: string, entryId: string) => void; onMatchCount?: (count: number) => void }) {
  const [directory, setDirectory] = useState<typeof extensionDirectory>([]);
  const [markets, setMarkets] = useState<ExtensionMarket[]>([]);
  const [plugins, setPlugins] = useState<InstalledExtension[]>([]), [source, setSource] = useState(''), [busy, setBusy] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [opened, setOpened] = useState<{ plugin: InstalledExtension; viewId: string } | null>(null), [skill, setSkill] = useState<{ pluginId: string; title: string; text: string; entryId: string; digest: string } | null>(null);
  const previewRef = useRef<HTMLElement>(null);
  const refresh = async () => {
    const result = await client.call('extension.list', { projectId });
    // The small index contains package summaries, not entry manifests. Read each
    // installed descriptor before rendering its entries; listing executes no code.
    const described = await Promise.all(result.plugins.map(p => client.call('extension.describe', { projectId, pluginId: p.id })));
    setPlugins(described as unknown as InstalledExtension[]); setDirectory(result.directory as typeof extensionDirectory); setMarkets(result.markets);
  };
  useEffect(() => { void refresh().catch(e => setError(e.message)); }, [client, projectId]);
  const act = async (label: string, run: () => Promise<unknown>) => {
    setBusy(label); setMessage(''); setError('');
    try { await run(); await refresh(); setMessage(label + (" " + uiText("finished."))); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(''); }
  };
  const manage = (p: InstalledExtension, action: 'enable' | 'disable' | 'remove') => act(action === 'remove' ? uiText("Remove plugin") : action === 'enable' ? uiText("Enable plugin") : uiText("Disable plugin"), async () => {
    await client.call('extension.manage', { pluginId: p.id, expectedDigest: p.digest, action });
    if (opened?.plugin.id === p.id) setOpened(null);
  });
  const matches = (value: unknown) => JSON.stringify(value).toLowerCase().includes(query.trim().toLowerCase());
  const visible = plugins.filter(p => matches(p) || matches([p.title, p.description, ...p.manifest.views.map(v => v.title),
    ...p.manifest.skills.map(s => s.title), ...p.manifest.operations.flatMap(o => [o.title, o.description])]
    .map(label => extensionText(p.id, label))) || markets.some(m => m.plugins.some(e => e.id === p.id && e.version === p.version && matches(e))));
  useEffect(() => { onMatchCount?.(visible.length); }, [visible.length, onMatchCount]);
  useEffect(() => {
    if (opened && previewRef.current) {
      requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  }, [opened?.plugin.id, opened?.viewId]);
  const read = (plugin: InstalledExtension, entry: InstalledExtension['manifest']['skills'][number]) => act((uiText("Read") + " ") + entry.title, async () => {
    const result = await client.call('extension.content', { projectId, pluginId: plugin.id, expectedDigest: plugin.digest, kind: 'skill', entryId: entry.id });
    setSkill({ pluginId: plugin.id, title: entry.title, entryId: entry.id, digest: plugin.digest, text: result.text as string });
  });
  const chips = (p: InstalledExtension) => [{ icon: 'layout' as const, label: p.manifest.views.length ? 'UI' : uiText("No view"), count: p.manifest.views.length || undefined, detail: p.manifest.views.length ? uiText("HTML pages of its own, each in a frame of its own") : uiText("No page of its own; your Agent uses it") },
    { icon: 'tool' as const, label: uiText("MCP tools"), count: p.manifest.operations.length, detail: uiText("Operations an Agent calls through extension.call") }, { icon: 'book' as const, label: uiText("Skills"), count: p.manifest.skills.length, detail: uiText("Instructions an Agent reads before using it") }];
  const hasQuery = query.trim().length > 0;
  const installedList = <>
    {!plugins.length ? <p className="plugin-empty">{uiText("No third-party plugin is installed in this Rho.")}</p> : !visible.length && <p className="plugin-empty">{uiText("No installed third-party plugins match “")}{query}”.</p>}
    <div className="extension-list">{visible.map(p => {
      const firstView = p.manifest.views[0];
      const caption = (source?: string) => extensionText(p.id, source);
      return <article key={p.id} id={'third-party-' + p.id}>
      <header className="extension-head">
        <span className="extension-mark" aria-hidden="true">{(p.title || p.id).trim().charAt(0).toUpperCase() || '?'}</span>
        <div className="extension-title"><h3>{caption(p.title)}</h3><p>{caption(p.description)}</p></div>
        <span className={'extension-state' + (p.enabled ? ' on' : '')}><span className={'status-dot' + (p.enabled ? ' live' : '')} />{p.version} · {p.enabled ? uiText("Enabled") : uiText("Disabled")}</span>
      </header>
      <span className="plugin-kinds">{chips(p).map(c => <span key={c.label} className={'plugin-kind' + (c.label === 'UI' ? ' plugin-kind-ui' : c.label === uiText("No view") ? ' plugin-kind-page' : '')} title={c.detail}><Icon name={c.icon} size={12} stroke={1.8} />{c.label}{c.count !== undefined && <span className="plugin-kind-count">{c.count}</span>}</span>)}</span>
      <p className="extension-source">{uiText("Installed from")} <code>{p.source}</code></p>
      {p.market && <p>{uiText("Installed from market:")} {p.market.title}</p>}
      <div className="extension-actions">
        {firstView && onOpenInStudio && <button className="primary" disabled={!!busy || !p.enabled} onClick={() => onOpenInStudio(p.id, firstView.id)}>{uiText("Open in Studio")}</button>}
        {firstView && <button disabled={!!busy || !p.enabled} onClick={() => { setOpened(cur => cur?.plugin.id === p.id && cur.viewId === firstView.id ? null : { plugin: p, viewId: firstView.id }); setSkill(null); }}>{opened?.plugin.id === p.id ? uiText("Close preview") : uiText("Preview here")}</button>}
        {canManage && <><button disabled={!!busy} onClick={() => void act(uiText("Update plugin"), async () => { await client.call('extension.install', { source: p.source, replace: p.id, expectedDigest: p.digest }, AbortSignal.timeout(240000)); if (opened?.plugin.id === p.id) setOpened(null); })}>{uiText("Update")}</button><button disabled={!!busy} onClick={() => void manage(p, p.enabled ? 'disable' : 'enable')}>{p.enabled ? uiText("Disable") : uiText("Enable")}</button><button className="danger" disabled={!!busy} onClick={() => void manage(p, 'remove')}>{uiText("Remove")}</button></>}
      </div>
      <div className="extension-entry-list">
        <h4>{uiText("Views")} <span className="plugin-count">{p.manifest.views.length}</span></h4>
        {!p.manifest.views.length && <p className="plugin-empty">{uiText("No view is declared.")}</p>}
        {p.manifest.views.map(view => <div className={'extension-entry' + (opened?.plugin.id === p.id && opened.viewId === view.id ? ' open' : '')} key={view.id}>
          <span className="plugin-entry-symbol" aria-hidden="true"><Icon name="layout" size={16} /></span>
          <span><strong>{caption(view.title)}</strong><code>{view.id} · {view.file}</code></span>
          {p.manifest.views.length > 1 && <button disabled={!!busy || !p.enabled} onClick={() => { setOpened(cur => cur?.plugin.id === p.id && cur.viewId === view.id ? null : { plugin: p, viewId: view.id }); setSkill(null); }}>{opened?.plugin.id === p.id && opened.viewId === view.id ? uiText("Close preview") : uiText("Preview")}</button>}
          {p.manifest.views.length > 1 && onOpenInStudio && <button disabled={!!busy || !p.enabled} onClick={() => onOpenInStudio(p.id, view.id)}>{uiText("Open in Studio")}</button>}
        </div>)}
        <h4>{uiText("Skills")} <span className="plugin-count">{p.manifest.skills.length}</span></h4>
        {!p.manifest.skills.length && <p className="plugin-empty">{uiText("No Skill is declared.")}</p>}
        {p.manifest.skills.map(entry => <div className="extension-entry" key={entry.id}>
          <span className="plugin-entry-symbol" aria-hidden="true"><Icon name="document" size={16} /></span>
          <span><strong>{caption(entry.title)}</strong><code>{entry.id} · {entry.file}</code></span>
          <button disabled={!!busy || !p.enabled} onClick={() => void read(p, entry)}>{uiText("Read")} {caption(entry.title)}</button>
        </div>)}
      </div>
      {skill?.pluginId === p.id && <section className="extension-guide"><div className="extension-open-bar"><span><strong>{caption(skill.title)}</strong> · <code>{skill.entryId}</code> {uiText("· package digest")} <code>{skill.digest.slice(0, 12)}…</code></span><button onClick={() => setSkill(null)}>{uiText("Close guide")}</button></div><pre>{skill.text}</pre></section>}
      {opened?.plugin.id === p.id && <section ref={previewRef} className="extension-open"><div className="extension-open-bar"><span><strong>{caption(opened.plugin.manifest.views.find(v => v.id === opened.viewId)?.title)}</strong> {uiText("· the package’s own page, in a frame that reaches nothing of Rho but this plugin’s operations")}</span><button onClick={() => setOpened(null)}>{uiText("Close view")}</button></div><ExtensionView key={opened.plugin.digest + opened.viewId} {...opened} client={client} projectId={projectId} /></section>}
      <details className="extension-operations"><summary>{uiText("MCP operations")} <span className="plugin-count">{p.manifest.operations.length}</span></summary>
        <p>{uiText("Your Agent reads this package with")} <code>extension.describe</code> {uiText("and invokes its declared operations with")} <code>extension.call</code> {uiText("through the shared Rho MCP connection.")}</p>
        {p.manifest.operations.map(operation => <details className="plugin-operation" key={operation.id}><summary>{caption(operation.title)} · <code>{operation.id}</code></summary>
          <p>{caption(operation.description)}</p><p>{uiText("Effect:")} {operation.effect}</p><p>{uiText("Uses")} {operation.methods.map(m => <code key={m}>{m} </code>)}</p><pre>{JSON.stringify(operation.inputSchema, null, 2)}</pre>
        </details>)}
      </details>
      <details className="extension-identity"><summary>{uiText("Package identity")}</summary><dl><dt>{uiText("Package")}</dt><dd>{p.name}</dd><dt>{uiText("Digest")}</dt><dd>{p.digest}</dd>{p.sourceCommit && <><dt>{uiText("Git commit")}</dt><dd>{p.sourceCommit}</dd></>}</dl></details>
    </article>;
    })}</div>
  </>;
  const installAndMarkets = <>
    {canManage && <form className="plugin-install" onSubmit={e => { e.preventDefault(); void act('Install plugin', async () => { await client.call('extension.install', { source: source.trim() }, AbortSignal.timeout(240000)); setSource(''); }); }}>
      <label htmlFor="plugin-source">{uiText("Package source")}</label><div><input id="plugin-source" value={source} onChange={e => setSource(e.target.value)} placeholder={uiText("npm package, local folder, .tgz or git+https source")} required /><button disabled={!!busy || !source.trim()}>{busy === 'Install plugin' ? uiText("Installing…") : uiText("Install plugin")}</button></div>
    </form>}
    <ExtensionMarkets client={client} markets={markets} installed={plugins} canManage={canManage} query={query} changed={refresh} />
  </>;
  return <section className="third-party-plugins" aria-labelledby="third-party-title">
    <header><h2 id="third-party-title">{uiText("Third-party plugins")}</h2><p>{uiText("Independent packages that add tools, Skills and pages of their own. They run native code with your permissions, so choose sources you trust.")}</p><button disabled={!!busy} onClick={() => void act(uiText("Refresh plugins"), refresh)}>{uiText("Refresh plugins")}</button></header>
    <p role="status" className="extension-status">{busy && busy !== 'Install plugin' ? busy + '…' : message}</p>{error && <p role="alert" className="extension-error">{error} <button disabled={!!busy} onClick={() => void act(uiText("Refresh plugins"), refresh)}>{uiText("Refresh")}</button></p>}
    {hasQuery ? <>{installedList}{installAndMarkets}</> : <>{installAndMarkets}{installedList}</>}
    {canManage && directory.filter(entry => !plugins.some(p => p.id === entry.id) && matches(entry)).map(entry => <article className="extension-discovery" key={entry.id}><h3>{extensionText(entry.id, entry.title)} <small>{entry.version}</small></h3><p>{entry.description}</p><p>{entry.needs}</p><div className="extension-actions"><button disabled={!!busy} onClick={() => void act((uiText("Install") + " ") + entry.title, () => client.call('extension.install', { source: entry.source }, AbortSignal.timeout(240000)))}>{uiText("Install")} {extensionText(entry.id, entry.title)}</button><a href={entry.repository} target="_blank" rel="noreferrer">{uiText("Source and documentation ↗")}</a></div><details><summary>{uiText("Installation source")}</summary><p className="extension-source">{entry.source}</p></details></article>)}
    <details className="extension-development"><summary>{uiText("Develop and contribute a plugin")}</summary><p>{uiText("Start with")} <code>rho plugin create my-plugin</code>{uiText(", then")} <code>rho plugin dev ./my-plugin</code>{uiText(". Rho watches your package and installs valid changes. Reopen its view after an update.")}</p><p>{uiText("Build your package, check it with")} <code>rho plugin check</code>{uiText(", and share a Git source or npm tarball. You own its repository and releases.")}</p><a href="https://github.com/YuLab-SMU/Rho/blob/main/docs/THIRD-PARTY-PLUGINS.md" target="_blank" rel="noreferrer">{uiText("Authoring and contribution guide ↗")}</a></details>
  </section>;
}
