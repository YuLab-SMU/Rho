import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { VisualSessionStore, sanitizeAndBoundTree } from '../dist/visual/session-store.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'dist', 'cli.js');
const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));

const runRho = (args, env = process.env) => new Promise(resolve => {
  execFile(process.execPath, [cli, ...args], { env, timeout: 60000, windowsHide: true }, (error, stdout, stderr) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
  });
});

test('VisualSessionStore enforces budgets, LRU eviction, staleness and secret/path redaction', () => {
  const store = new VisualSessionStore({ maxTabsPerProject: 2, staleAfterMs: 5000, evictAfterMs: 30000, maxTreeBytes: 1200, maxSyncBytes: 4096 });
  const home = os.homedir();
  const t0 = 1_000_000;

  const synced = store.sync({
    projectId: 'p1',
    tabId: 'tab-a',
    visible: true,
    viewport: { width: 1440, height: 900, dpr: 2 },
    theme: { palette: 'sage', scheme: 'dark' },
    address: { page: 'studio', workspace: 'workspace', activeViewId: 'v-code' },
    tree: {
      capturedAt: new Date(t0).toISOString(),
      phase: 'live',
      page: 'studio',
      compositionId: 'workspace',
      compositionVersion: 3,
      replayAt: null,
      chrome: 'full',
      viewport: { width: 1440, height: 900, dpr: 2 },
      alerts: [`Error in ${home}/secret.R with Bearer abcdefghijklmnopqrstuvwxyz123456`],
      overlays: [],
      stickyNotes: [],
      panes: [],
      shadowRootCount: 1,
      frameCount: 0,
      overflowX: false,
      truncated: false,
      omittedNodes: 0,
    },
  }, ['/tmp/my-project'], t0);
  assert.equal(synced.synced, true);
  assert.equal(synced.activeTabs, 1);

  const fresh = store.latest('p1', t0 + 1000);
  assert.equal(fresh.status.connected, true);
  assert.equal(fresh.status.stale, false);
  assert.equal(fresh.status.tabId, 'tab-a');
  assert.ok(!fresh.record.tree.alerts[0].includes(home), 'home path must be redacted');
  assert.ok(!fresh.record.tree.alerts[0].includes('abcdefghijklmnopqrstuvwxyz'), 'bearer token must be redacted');

  const stale = store.latest('p1', t0 + 8000);
  assert.equal(stale.status.stale, true);

  // Adding a hidden tab and a third tab evicts the hidden tab first (LRU).
  store.sync({ projectId: 'p1', tabId: 'tab-hidden', visible: false, viewport: { width: 1280, height: 800, dpr: 1 }, address: { page: 'overview' } }, [], t0 + 2000);
  store.sync({ projectId: 'p1', tabId: 'tab-b', visible: true, viewport: { width: 1280, height: 800, dpr: 1 }, address: { page: 'graph' } }, [], t0 + 3000);
  const afterEvict = store.latest('p1', t0 + 3500);
  assert.equal(afterEvict.status.activeTabs, 2);
  assert.equal(afterEvict.status.tabId, 'tab-b');

  // Oversized sync payload is refused with a typed limit Fault.
  assert.throws(() => store.sync({
    projectId: 'p1',
    tabId: 'tab-huge',
    visible: true,
    viewport: { width: 1280, height: 800, dpr: 1 },
    address: { page: 'overview' },
    tree: {
      capturedAt: new Date(t0).toISOString(),
      phase: 'live',
      page: 'overview',
      compositionId: null,
      compositionVersion: null,
      replayAt: null,
      chrome: 'full',
      viewport: { width: 1280, height: 800, dpr: 1 },
      alerts: [],
      overlays: [],
      stickyNotes: [],
      panes: Array.from({ length: 40 }, (_, i) => ({
        id: `pane-${i}`,
        component: 'rho.editor',
        state: 'ready',
        rect: [0, 0, 400, 300],
        empty: false,
        summary: { text: 'x'.repeat(200) },
      })),
      shadowRootCount: 0,
      frameCount: 0,
      overflowX: false,
      truncated: false,
      omittedNodes: 0,
    },
  }, [], t0 + 4000), e => e.kind === 'limit');

  // Oversized tree is gracefully truncated within maxTreeBytes.
  const bounded = sanitizeAndBoundTree({
    capturedAt: new Date(t0).toISOString(),
    phase: 'live',
    page: 'studio',
    compositionId: 'workspace',
    compositionVersion: 1,
    replayAt: null,
    chrome: 'full',
    viewport: { width: 1280, height: 800, dpr: 1 },
    alerts: [],
    overlays: [],
    stickyNotes: [],
    panes: Array.from({ length: 12 }, (_, i) => ({
      id: `v-${i}`,
      component: 'rho.editor',
      state: 'ready',
      rect: [0, 0, 400, 300],
      empty: false,
      summary: { excerpt: 'line '.repeat(50) },
    })),
    shadowRootCount: 0,
    frameCount: 0,
    overflowX: false,
    truncated: false,
    omittedNodes: 0,
  }, 900);
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.omittedNodes > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 900);
});

test('Agent Visual Lens end-to-end: headless warm render, Shadow-DOM + sandboxed rho.html iframe bridge, live browser sync, multimodal MCP and rho visual CLI', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-visual-lens-'));
  const projectsRoot = path.join(dir, 'projects');
  const stateDir = path.join(dir, 'state');
  const projectDir = path.join(projectsRoot, 'demo-lens');
  await fs.mkdir(projectDir, { recursive: true });

  // Seed real project files: an R script, a CSV table, and an HTML report containing a ShadowRoot + SVG.
  const scriptLines = Array.from({ length: 90 }, (_, i) => `# line ${i + 1}\nx_${i + 1} <- ${i + 1} * 2`).join('\n') + '\n';
  await fs.writeFile(path.join(projectDir, 'analysis.R'), scriptLines, 'utf8');
  await fs.writeFile(path.join(projectDir, 'metrics.csv'), 'gene,log2fc,padj\nTP53,2.45,0.0001\nEGFR,-1.82,0.0023\nMYC,1.34,0.0110\n', 'utf8');
  await fs.writeFile(path.join(projectDir, 'report.html'), `<!DOCTYPE html>
<html>
<head><title>QC Visual Report</title></head>
<body>
  <h1>Expression QC Summary</h1>
  <p>Three differentially expressed markers passed FDR &lt; 0.05.</p>
  <svg width="120" height="40"><rect width="120" height="40" fill="#1e6b52"/></svg>
  <div id="shadow-host"></div>
  <button type="button">Inspect Markers</button>
  <script>
    const host = document.getElementById('shadow-host');
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<h2>Shadow QC Widget</h2><p>Shadow metric: AUC 0.94</p>';
  </script>
</body>
</html>`, 'utf8');

  const service = await new RhoService({ root: projectsRoot, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let mcpClient;
  let humanBrowser;

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.open', { path: 'demo-lens' });
    const docScript = await admin.call('document.open', { projectId: project.id, path: 'analysis.R' });
    const docReport = await admin.call('document.open', { projectId: project.id, path: 'report.html' });

    // Arrange a real Studio workspace with a split + tabbed group (analysis.R visible, report.html as second tab).
    await admin.call('composition.apply', {
      projectId: project.id,
      compositionId: 'workspace',
      expectedVersion: 0,
      changeId: 'visual-layout-init',
      operations: [{
        op: 'replace',
        rootId: 'tabs-root',
        nodes: [
          { id: 'tabs-root', kind: 'group', children: ['v-script', 'v-report'] },
          { id: 'v-script', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'analysis.R' }, bindings: { document: { kind: 'live-document', documentId: docScript.id } } },
          { id: 'v-report', kind: 'view', component: 'html.reader', version: '0.1.0', props: { title: 'report.html' }, bindings: { document: { kind: 'live-document', documentId: docReport.id } } },
        ],
      }],
    });

    // Provision a default layered-business Agent grant and verify authorization boundaries.
    const granted = await admin.call('session.grant', { projectId: project.id, externalSessionId: 'visual-agent' });
    assert.ok(granted.methods.includes('visual.read'), 'default layered-business grant includes visual.read');
    assert.ok(!granted.methods.includes('visual.session.sync'), 'Agents must never be granted visual.session.sync');

    const agentConn = JSON.parse(await fs.readFile(granted.connectionFile, 'utf8'));
    const agentHttp = new RhoClient({ url: agentConn.url, token: agentConn.token });
    await assert.rejects(
      () => agentHttp.call('visual.session.sync', {
        projectId: project.id,
        tabId: 'spoof-tab',
        visible: true,
        viewport: { width: 1280, height: 800, dpr: 1 },
        address: { page: 'overview' },
      }),
      e => ['scope', 'unauthorized'].includes(e?.error?.kind),
      'Agent credential must be refused on visual.session.sync',
    );

    // Connect via real MCP stdio client.
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, '--mcp', granted.connectionFile],
      env: process.env,
    });
    mcpClient = new Client({ name: 'visual-mcp-tester', version: '1.0.0' }, { capabilities: {} });
    await mcpClient.connect(transport);

    const toolNames = (await mcpClient.listTools()).tools.map(t => t.name);
    assert.ok(toolNames.includes('rho_visual_read'), 'MCP server exposes rho_visual_read');

    // 1. Cold headless multimodal read via rho_visual_read (no human browser open yet).
    const coldReply = await mcpClient.callTool({
      name: 'rho_visual_read',
      arguments: { page: 'studio', workspace: 'workspace', mode: 'both', format: 'webp', maxWidth: 1024 },
    });
    assert.equal(coldReply.isError, false, JSON.stringify(coldReply.content[0]));
    assert.equal(coldReply.content.length, 2, 'mode="both" returns [text, image] multimodal blocks');
    assert.equal(coldReply.content[0].type, 'text');
    assert.equal(coldReply.content[1].type, 'image');
    assert.equal(coldReply.content[1].mimeType, 'image/webp');

    const coldJson = JSON.parse(coldReply.content[0].text);
    assert.equal(coldJson.ok, true);
    assert.equal(coldJson.value.source, 'headless-render');
    assert.equal(coldJson.value.liveSession.connected, false);
    assert.equal(coldJson.value.diagnostics.warmHit, false);
    assert.ok(!('dataBase64' in coldJson.value.image), 'text block must not duplicate raw base64 image');
    assert.ok(coldJson.value.tree.panes.some(p => p.id === 'v-script'), 'visible editor pane extracted');

    const webpBytes = Buffer.from(coldReply.content[1].data, 'base64');
    assert.equal(webpBytes.subarray(0, 4).toString('ascii'), 'RIFF', 'valid WebP RIFF header');
    assert.equal(webpBytes.subarray(8, 12).toString('ascii'), 'WEBP', 'valid WebP WEBP signature');

    // 2. Warm headless read deep-linking to background sandboxed rho.html view (`view: "v-report"`)
    //    verifying warmHit, sandboxed iframe bridge + open ShadowRoot extraction inside the iframe,
    //    and zero mutation to persisted composition version.
    const reportReply = await mcpClient.callTool({
      name: 'rho_visual_read',
      arguments: { page: 'studio', workspace: 'workspace', view: 'v-report', mode: 'both' },
    });
    assert.equal(reportReply.isError, false, JSON.stringify(reportReply.content[0]));
    assert.equal(reportReply.content.length, 2);
    const reportJson = JSON.parse(reportReply.content[0].text);
    assert.equal(reportJson.value.diagnostics.warmHit, true, 'second visual read reuses warm headless page');
    const reportPane = reportJson.value.tree.panes.find(p => p.id === 'v-report');
    assert.ok(reportPane, `expected v-report pane in ${JSON.stringify(reportJson.value.tree.panes)}`);
    assert.ok(reportPane.frames?.length >= 1, `expected sandboxed iframe summary in ${JSON.stringify(reportPane)}`);
    assert.equal(reportPane.frames[0].state, 'ok', `sandboxed rho.html iframe bridge must return state="ok": ${JSON.stringify(reportPane.frames[0])}`);
    assert.ok(reportPane.frames[0].headings?.includes('Expression QC Summary'), `iframe headings extracted: ${JSON.stringify(reportPane.frames[0])}`);
    assert.ok((reportPane.frames[0].svgCanvasCount ?? 0) >= 1, 'iframe SVG counted');
    assert.ok((reportPane.frames[0].shadowRootCount ?? 0) >= 1, 'ShadowRoot inside sandboxed iframe detected');
    assert.ok((reportPane.frames[0].textExcerpt ?? '').includes('AUC 0.94'), `ShadowRoot text inside sandboxed iframe must be included in textExcerpt: ${JSON.stringify(reportPane.frames[0])}`);

    const compAfter = await admin.call('composition.read', { projectId: project.id, compositionId: 'workspace' });
    assert.equal(compAfter.version, 1, 'read-only deep-link view jump must never mutate composition version');

    // 3. Verify `rho_call("visual.read")` multimodal parity.
    const idx = await mcpClient.callTool({ name: 'rho_index', arguments: { search: 'visual.read' } });
    const idxJson = JSON.parse(idx.content[0].text);
    const visualEntry = idxJson.value.entries.find(e => e.id === 'visual.read');
    assert.ok(visualEntry, 'rho_index lists visual.read');
    const resolved = await mcpClient.callTool({
      name: 'rho_resolve',
      arguments: { catalogRef: idxJson.value.catalogRef, selected: ['visual.read'] },
    });
    assert.equal(resolved.isError, false);
    const callReply = await mcpClient.callTool({
      name: 'rho_call',
      arguments: {
        operation: 'visual.read',
        contractRef: visualEntry.contractRef,
        input: { page: 'overview', mode: 'both', format: 'webp' },
      },
    });
    assert.equal(callReply.isError, false, JSON.stringify(callReply.content[0]));
    assert.equal(callReply.content.length, 2, 'rho_call("visual.read") also emits [text, image] multimodal blocks');
    assert.equal(callReply.content[1].type, 'image');

    // 4. Open a real human browser tab (NOT marked __rhoVisualRenderer) to test live session sync!
    const launched = await launchCaptureBrowser('auto');
    humanBrowser = launched.browser;
    const humanContext = await humanBrowser.newContext({ viewport: { width: 1360, height: 860 } });
    const humanPage = await humanContext.newPage();
    await humanPage.goto(`${service.url}/#project=${encodeURIComponent(project.id)}&page=graph`, { waitUntil: 'domcontentloaded' });
    await humanPage.waitForSelector('.application[data-rho-phase="live"][data-rho-page="graph"]', { timeout: 15000 });

    // Inject an open ShadowRoot widget into the live human tab and trigger a focus/click event to exercise live Shadow-DOM sync.
    await humanPage.evaluate(() => {
      const main = document.getElementById('main') ?? document.body;
      const widget = document.createElement('div');
      widget.id = 'live-shadow-widget';
      widget.style.cssText = 'position:relative;padding:8px;min-height:24px;';
      const sr = widget.attachShadow({ mode: 'open' });
      sr.innerHTML = '<h3>Live Shadow Lens Marker</h3><button>Refresh Metric</button>';
      main.prepend(widget);
      widget.click();
    });

    // Poll briefly for debounced visual.session.sync (~350-400ms) to arrive at server memory.
    let liveTreeReply;
    let liveTreeJson;
    for (let attempt = 0; attempt < 25; attempt++) {
      liveTreeReply = await mcpClient.callTool({ name: 'rho_visual_read', arguments: { mode: 'tree' } });
      liveTreeJson = JSON.parse(liveTreeReply.content[0].text);
      if (liveTreeJson.value.source === 'live-session' && liveTreeJson.value.tree?.shadowRootCount >= 1) break;
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(liveTreeJson.value.source, 'live-session', `expected live-session sync, got ${JSON.stringify(liveTreeJson.value)}`);
    assert.equal(liveTreeJson.value.pixelSource, 'none');
    assert.equal(liveTreeJson.value.liveSession.connected, true);
    assert.equal(liveTreeJson.value.liveSession.stale, false);
    assert.equal(liveTreeJson.value.address.page, 'graph');
    assert.ok(liveTreeJson.value.tree.shadowRootCount >= 1, 'live ShadowRoot counted in synced tree');
    assert.ok(JSON.stringify(liveTreeJson.value.tree).includes('Live Shadow Lens Marker'), 'live ShadowRoot text extracted');
    assert.ok(liveTreeJson.value.renderMs < 150, `live tree fast path must be sub-150ms (got ${liveTreeJson.value.renderMs}ms)`);

    // Multimodal live hydrated read (mode="both") combines live tree with warm hydrated screenshot.
    const liveBothReply = await mcpClient.callTool({ name: 'rho_visual_read', arguments: {} });
    assert.equal(liveBothReply.isError, false);
    assert.equal(liveBothReply.content.length, 2);
    const liveBothJson = JSON.parse(liveBothReply.content[0].text);
    assert.equal(liveBothJson.value.source, 'live-session');
    assert.equal(liveBothJson.value.pixelSource, 'headless-hydrated');
    assert.equal(liveBothJson.value.address.page, 'graph');

    // 5. CLI `rho visual` and `rho tool visual_read` verification.
    const cliLive = await runRho(['visual', 'live', projectDir, '--state-dir', stateDir, '--json']);
    assert.equal(cliLive.code, 0, cliLive.stderr);
    assert.equal(JSON.parse(cliLive.stdout).source, 'live-session');

    const cliShotPath = path.join(dir, 'cli-shot.webp');
    const cliShot = await runRho(['visual', 'shot', projectDir, '--state-dir', stateDir, '--page', 'studio', '--workspace', 'workspace', '--out', cliShotPath, '--json']);
    assert.equal(cliShot.code, 0, cliShot.stderr);
    const cliShotJson = JSON.parse(cliShot.stdout);
    assert.equal(cliShotJson.image.path, cliShotPath);
    assert.ok((await fs.stat(cliShotPath)).size > 500);

    const cliDoctor = await runRho(['visual', 'doctor', '--json']);
    assert.equal(cliDoctor.code, 0, cliDoctor.stderr);
    assert.equal(JSON.parse(cliDoctor.stdout).browser.available, true);

    const toolShotPath = path.join(dir, 'tool-shot.webp');
    const toolVisual = await runRho(['tool', 'visual_read', '{"page":"studio","workspace":"workspace","mode":"both"}', '--as', 'shell-visual-agent', '--project', projectDir, '--state-dir', stateDir, '--out', toolShotPath]);
    assert.equal(toolVisual.code, 0, toolVisual.stderr);
    const toolJson = JSON.parse(toolVisual.stdout);
    assert.equal(toolJson.ok, true);
    assert.equal(toolJson.value.savedImagePath, toolShotPath);
    assert.ok((await fs.stat(toolShotPath)).size > 500);
    assert.ok(toolVisual.stdout.length < 20000, 'rho tool visual_read stdout must stay compact without base64 spam');
  } finally {
    await humanBrowser?.close().catch(() => {});
    await mcpClient?.close().catch(() => {});
    await service.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
