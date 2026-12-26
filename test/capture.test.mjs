import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import {
  buildConcatManifest,
  buildHashFragment,
  buildTargetUrl,
  captureLimits,
  captureMotion,
  captureReplay,
  captureShot,
  captureStoryboard,
  inferFormat,
  launchCaptureBrowser,
  parseDpr,
  parseViewport,
  planReplayFromTurns,
  probeMediaTools,
  redactText,
  sanitizeUrl,
  scaleFilter,
  serializeManifest,
} from '../dist/capture/index.js';

let sharedBrowser;
let sharedBrowserName;
before(async () => {
  const launched = await launchCaptureBrowser('auto').catch(() => null);
  sharedBrowser = launched?.browser;
  sharedBrowserName = launched?.name;
});
after(async () => {
  await sharedBrowser?.close();
});

test('URL hash builder and sanitizer preserve explicit addressing without leaking credentials', () => {
  const hash = buildHashFragment({
    projectId: 'proj-123',
    page: 'studio',
    workspace: 'workspace',
    panel: 'none',
    replayAt: 1700000123456,
    chrome: 'stage',
  });
  assert.equal(hash, '#project=proj-123&page=studio&workspace=workspace&panel=none&replayAt=1700000123456&chrome=stage');

  const url = buildTargetUrl('http://127.0.0.1:61515/', { projectId: 'proj-123', page: 'studio', workspace: 'workspace' });
  assert.equal(url, 'http://127.0.0.1:61515/#project=proj-123&page=studio&workspace=workspace');
  assert.equal(sanitizeUrl('http://user:pass@127.0.0.1:61515/api/v2/events?token=abc#pair=secret'), 'http://127.0.0.1:61515/api/v2/events');
});

test('viewport, dpr, format and ffmpeg helpers enforce bounds and even dimensions', () => {
  assert.deepEqual(parseViewport('1440x880'), [1440, 880]);
  assert.throws(() => parseViewport('99x99'), /outside allowed bounds/);
  assert.throws(() => parseViewport('4000x2000'), /outside allowed bounds/);
  assert.equal(parseDpr(2), 2);
  assert.throws(() => parseDpr(3), /between 1 and 2/);
  assert.equal(inferFormat('out.png'), 'png');
  assert.equal(inferFormat('out.GIF'), 'gif');
  assert.equal(inferFormat('out.mp4'), 'mp4');
  assert.equal(inferFormat('out.webm'), 'webm');
  assert.throws(() => inferFormat('out.avi'), /Unsupported output extension/);

  assert.equal(scaleFilter(1000), 'scale=1000:-2:flags=lanczos');
  assert.equal(scaleFilter(1001), 'scale=1000:-2:flags=lanczos');
  assert.equal(scaleFilter(undefined), 'scale=trunc(iw/2)*2:trunc(ih/2)*2');

  const concat = buildConcatManifest([
    { file: '/tmp/a.png', holdMs: 850 },
    { file: "/tmp/it's.png", holdMs: 2200 },
  ]);
  assert.match(concat, /^ffconcat version 1\.0\n/);
  assert.match(concat, /duration 0\.8500/);
  assert.match(concat, /duration 2\.2000/);
  // Final frame must be repeated without duration for ffmpeg concat demuxer.
  assert.ok(concat.trimEnd().endsWith("file '/tmp/it'\\''s.png'"));
});

test('manifest serialization redacts home paths and blocks credential leaks', () => {
  const home = os.homedir();
  assert.equal(redactText(`${home}/Projects/demo/out.png`), '<home>/Projects/demo/out.png');

  const base = {
    tool: 'rho-capture',
    schemaVersion: 1,
    mode: 'shot',
    capturedAt: new Date().toISOString(),
    browser: 'chrome',
    viewport: { width: 1200, height: 800, dpr: 1 },
    chrome: 'stage',
    project: { id: 'p1', name: 'demo' },
    partial: false,
    stages: [],
    outputs: [{ path: `${home}/out.png`, format: 'png', bytes: 100, sha256: 'a'.repeat(64) }],
    diagnostics: { pageErrors: [], consoleErrors: [], httpErrors: [], httpErrorsTotal: 0 },
  };
  const serialized = serializeManifest(base);
  assert.ok(!serialized.includes(home));
  assert.ok(serialized.includes('<home>/out.png'));

  const leaky = { ...base, diagnostics: { ...base.diagnostics, consoleErrors: ['Authorization: Bearer secret_token_1234567890abcdef'] } };
  assert.throws(() => serializeManifest(leaky), /credential-like text/);
});

test('end-to-end captureShot and captureStoryboard render explicit workspace without flicker or leaked layout edits', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-test-'));
  const service = await new RhoService({
    root,
    stateDir: path.join(root, 'state'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: false,
  }).start();

  try {
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const created = await client.call('project.create', { name: 'capture-demo' });
    const projectId = created.id;
    await fs.writeFile(path.join(created.root, 'analysis.R'), 'x <- 1:10\nmean(x)\n', 'utf8');
    await fs.writeFile(path.join(created.root, 'notes.md'), '# Capture Check\n\nDeterministic paint-settled capture.\n', 'utf8');

    const outDir = path.join(root, 'out');
    // 1. Direct PNG shot on Overview
    const shotPath = path.join(outDir, 'overview.png');
    const shotManifest = path.join(outDir, 'overview.manifest.json');
    const shot = await captureShot({
      baseUrl: service.url,
      projectId,
      projectName: 'capture-demo',
      page: 'overview',
      chrome: 'full',
      viewport: [1200, 760],
      dpr: 1,
      browser: sharedBrowserName,
      browserInstance: sharedBrowser,
      out: shotPath,
      manifestPath: shotManifest,
    });
    assert.equal(shot.manifest.partial, false);
    assert.equal(shot.manifest.stages[0].settled, true);
    assert.equal(shot.manifest.stages[0].page, 'overview');
    assert.deepEqual(shot.manifest.diagnostics.pageErrors, []);
    assert.equal(shot.manifest.outputs[0].width, 1200);
    assert.equal(shot.manifest.outputs[0].height, 760);

    // 2. Storyboard stepping two views onto Studio workspace with restoreComposition: true
    const media = await probeMediaTools();
    const outputs = [
      { path: path.join(outDir, 'final.png'), format: 'png' },
      ...(media.ffmpeg && media.ffprobe
        ? [
            { path: path.join(outDir, 'demo.gif'), format: 'gif' },
            { path: path.join(outDir, 'demo.mp4'), format: 'mp4' },
          ]
        : []),
    ];

    const storyboard = {
      title: 'Two-step deterministic capture',
      viewport: [1200, 760],
      dpr: 1,
      page: 'studio',
      workspace: 'workspace',
      panel: 'none',
      chrome: 'stage',
      restoreComposition: true,
      steps: [
        {
          name: 'script-only',
          holdMs: 600,
          action: {
            kind: 'composition',
            compositionId: 'workspace',
            rootId: 'cap-root',
            nodes: [
              { id: 'cap-script', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'analysis.R' }, bindings: { document: { documentPath: 'analysis.R' } } },
              { id: 'cap-root', kind: 'group', children: ['cap-script'] },
            ],
          },
        },
        {
          name: 'tabbed-group',
          holdMs: 500,
          action: {
            kind: 'composition',
            compositionId: 'workspace',
            rootId: 'cap-root',
            nodes: [
              { id: 'cap-script', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'analysis.R' }, bindings: { document: { documentPath: 'analysis.R' } } },
              { id: 'cap-notes', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'notes.md' }, bindings: { document: { documentPath: 'notes.md' } } },
              { id: 'cap-root', kind: 'group', children: ['cap-script', 'cap-notes'] },
            ],
          },
        },
        {
          name: 'script-and-notes',
          holdMs: 900,
          action: {
            kind: 'composition',
            compositionId: 'workspace',
            rootId: 'cap-root',
            nodes: [
              { id: 'cap-script', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'analysis.R' }, bindings: { document: { documentPath: 'analysis.R' } } },
              { id: 'cap-notes', kind: 'view', component: 'rho.editor', version: '0.2.0', props: { title: 'notes.md' }, bindings: { document: { documentPath: 'notes.md' } } },
              { id: 'cap-left', kind: 'group', children: ['cap-script'] },
              { id: 'cap-right', kind: 'group', children: ['cap-notes'] },
              { id: 'cap-root', kind: 'group', children: ['cap-left', 'cap-right'], presentation: { mode: 'split', axis: 'horizontal', weights: [1, 1] } },
            ],
          },
        },
      ],
    };

    const run = await captureStoryboard({
      baseUrl: service.url,
      projectId,
      projectName: 'capture-demo',
      client,
      storyboard,
      outputs,
      width: 901, // Deliberately odd to verify even-dimension rounding (900x...)
      fps: 10,
      browser: sharedBrowserName,
      browserInstance: sharedBrowser,
      manifestPath: path.join(outDir, 'demo.manifest.json'),
    });

    assert.equal(run.manifest.partial, false);
    assert.equal(run.manifest.stages.length, 3);
    assert.equal(run.manifest.stages[0].settled, true);
    assert.equal(run.manifest.stages[0].compositionId, 'workspace');
    assert.equal(run.manifest.stages[1].settled, true);
    assert.equal(run.manifest.stages[2].settled, true);
    assert.ok((run.manifest.stages[2].compositionVersion ?? 0) > (run.manifest.stages[1].compositionVersion ?? 0));
    assert.deepEqual(run.manifest.diagnostics.pageErrors, []);

    if (media.ffmpeg && media.ffprobe) {
      const mp4 = run.manifest.outputs.find(o => o.format === 'mp4');
      const gif = run.manifest.outputs.find(o => o.format === 'gif');
      assert.ok(mp4 && mp4.bytes > 0);
      assert.ok(gif && gif.bytes > 0);
      assert.equal(mp4.width, 900);
      assert.equal(mp4.height % 2, 0);
      // 600ms + 500ms + 900ms = 2.0s exact duration across both formats.
      assert.ok(Math.abs((mp4.durationSeconds ?? 0) - 2.0) <= 0.15, `expected ~2.0s mp4, got ${mp4.durationSeconds}`);
      assert.ok(Math.abs((gif.durationSeconds ?? 0) - 2.0) <= 0.15, `expected ~2.0s gif, got ${gif.durationSeconds}`);
    }

    // Verify restoreComposition deleted the temporary workspace layout (Rho retains deleted history for undo).
    const afterCleanup = await client.call('composition.read', { projectId, compositionId: 'workspace' });
    assert.equal(afterCleanup.deleted, true);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('captureLimits exposes explicit resource budget defaults', () => {
  assert.equal(captureLimits.maxConcurrent, 1);
  assert.ok(captureLimits.maxOutputBytes >= 1024 * 1024);
  assert.ok(captureLimits.settleTimeoutMs >= 1000);
  assert.ok(captureLimits.maxMotionFrames >= 100);
});

test('planReplayFromTurns extracts chapter and step moments with bounds and uniform downsampling', () => {
  const t0 = Date.parse('2026-11-10T05:00:00.000Z');
  const turns = [
    {
      id: 't1',
      by: 'person',
      text: 'Analyze demand',
      sentAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 40_000).toISOString(),
      state: 'completed',
      steps: [
        { kind: 'tool', at: new Date(t0 + 5_000).toISOString(), startedAt: new Date(t0 + 2_000).toISOString(), toolKind: 'read', detail: 'data/rides.csv', outcome: 'returned' },
        { kind: 'tool', at: new Date(t0 + 15_000).toISOString(), startedAt: new Date(t0 + 10_000).toISOString(), toolKind: 'edit', detail: 'analysis.R', outcome: 'returned' },
        { kind: 'tool', at: new Date(t0 + 25_000).toISOString(), startedAt: new Date(t0 + 20_000).toISOString(), toolKind: 'execute', detail: 'Rscript analysis.R', outcome: 'returned' },
        { kind: 'text', at: new Date(t0 + 35_000).toISOString(), text: 'Done summarizing peak hours.' },
      ],
    },
  ];

  const byChapter = planReplayFromTurns(turns, { conversationId: 'c-test', granularity: 'chapter' });
  assert.equal(byChapter.conversationId, 'c-test');
  assert.equal(byChapter.granularity, 'chapter');
  assert.ok(byChapter.points.length >= 2);
  assert.equal(byChapter.points.at(-1).at, null);
  assert.equal(byChapter.omittedPoints, 0);

  const byStep = planReplayFromTurns(turns, { conversationId: 'c-test', granularity: 'step', includeFinalNow: false });
  assert.equal(byStep.granularity, 'step');
  assert.ok(byStep.points.every(p => typeof p.at === 'number'));
  assert.ok(byStep.points.length >= 3);

  const windowed = planReplayFromTurns(turns, { conversationId: 'c-test', granularity: 'step', fromMs: t0 + 10_000, toMs: t0 + 26_000, includeFinalNow: false });
  assert.ok(windowed.points.length >= 1 && windowed.points.length < byStep.points.length);

  const sampled = planReplayFromTurns(turns, { conversationId: 'c-test', granularity: 'step', maxPoints: 2, includeFinalNow: true });
  assert.equal(sampled.points.length, 2);
  assert.ok(sampled.omittedPoints > 0);
  assert.equal(sampled.points.at(-1).at, null);
});

test('captureReplay and captureMotion run read-only on seeded example without starting Core Host', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-ep23-'));
  const service = await new RhoService({
    root,
    stateDir: path.join(root, 'state'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: true,
  }).start();

  let hostStarts = 0;
  const origStart = service.bridge.ensureOwnedHost.bind(service.bridge);
  service.bridge.ensureOwnedHost = async (...args) => {
    hostStarts += 1;
    return origStart(...args);
  };

  try {
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const projects = await client.call('project.list', {});
    const project = projects[0];
    assert.ok(project);

    const outDir = path.join(root, 'out');
    const media = await probeMediaTools();

    // 1. Mode C: Replay-to-Media
    const replayOutputs = [
      { path: path.join(outDir, 'replay-final.png'), format: 'png' },
      ...(media.ffmpeg && media.ffprobe ? [{ path: path.join(outDir, 'replay.gif'), format: 'gif' }] : []),
    ];
    const replay = await captureReplay({
      baseUrl: service.url,
      projectId: project.id,
      projectName: 'bike-share-demand',
      granularity: 'chapter',
      viewport: [1200, 760],
      dpr: 1,
      outputs: replayOutputs,
      width: 900,
      fps: 10,
      browser: sharedBrowserName,
      browserInstance: sharedBrowser,
      manifestPath: path.join(outDir, 'replay.manifest.json'),
    });
    assert.equal(replay.manifest.mode, 'replay');
    assert.equal(replay.manifest.partial, false);
    assert.ok((replay.manifest.replay?.points ?? 0) >= 2);
    assert.deepEqual(replay.manifest.diagnostics.pageErrors, []);
    assert.ok(replay.manifest.stages.every(s => s.settled));
    assert.equal(hostStarts, 0);

    // 2. Mode B: CDP Live Motion Capture
    const convId = replay.manifest.replay.conversationId;
    const motionOutputs = [
      { path: path.join(outDir, 'motion-final.png'), format: 'png' },
      ...(media.ffmpeg && media.ffprobe ? [{ path: path.join(outDir, 'motion.mp4'), format: 'mp4' }] : []),
    ];
    const motion = await captureMotion({
      baseUrl: service.url,
      projectId: project.id,
      projectName: 'bike-share-demand',
      storyboard: {
        title: 'Motion test',
        mode: 'motion',
        viewport: [1200, 760],
        dpr: 1,
        page: 'studio',
        conversation: convId,
        panel: 'agent',
        chrome: 'full',
        steps: [
          { name: 'open-steps', action: { kind: 'click', selector: 'button[aria-label="Replay"]' }, holdMs: 300 },
          { name: 'close-steps', action: { kind: 'press', key: 'Escape' }, holdMs: 250 },
        ],
      },
      outputs: motionOutputs,
      width: 900,
      fps: 12,
      browser: sharedBrowserName,
      browserInstance: sharedBrowser,
      manifestPath: path.join(outDir, 'motion.manifest.json'),
    });
    assert.equal(motion.manifest.mode, 'motion');
    assert.equal(motion.manifest.partial, false);
    assert.equal(motion.manifest.markers?.length, 2);
    assert.equal(motion.manifest.markers[0].name, 'open-steps');
    assert.equal(motion.manifest.markers[1].name, 'close-steps');
    assert.ok(motion.manifest.markers[1].atMs >= motion.manifest.markers[0].atMs);
    assert.deepEqual(motion.manifest.diagnostics.pageErrors, []);
    assert.equal(hostStarts, 0);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('capture.export enforces browser:local authorization, exclusive export folders and path containment', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-export-'));
  const service = await new RhoService({
    root,
    stateDir: path.join(root, 'state'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: false,
  }).start();

  const post = async (method, body, token) => {
    const res = await fetch(`${service.url}/api/v2/${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'export-auth' });

    // 1. Operator token is refused by scope check.
    const asOperator = await post('capture.export', { projectId: project.id, mode: 'shot', format: 'png' }, service.adminToken);
    assert.equal(asOperator.status, 403);
    assert.equal(asOperator.json.error.kind, 'scope');

    // 2. Narrowed --pair browser session does not authorize capture.export.
    const pairing = await admin.call('session.browser.pair', {});
    const pairRes = await fetch(`${service.url}/api/browser/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: service.url },
      body: JSON.stringify({ code: pairing.code }),
    });
    const paired = (await pairRes.json()).value;
    assert.ok(!paired.methods.includes('capture.export'));
    const asPaired = await post('capture.export', { projectId: project.id, mode: 'shot', format: 'png' }, paired.token);
    assert.equal(asPaired.status, 401);
    assert.equal(asPaired.json.error.kind, 'unauthorized');

    // 3. Agent grant cannot include capture.export (neither by default nor explicitly).
    const connFile = path.join(root, 'state', 'agent-default.json');
    const agentConn = await service.agentConnection(project.id, 'ext-1', connFile);
    assert.ok(!agentConn.methods.includes('capture.export'));
    await assert.rejects(
      () => service.agentConnection(project.id, 'ext-2', path.join(root, 'state', 'agent-bad.json'), ['capture.export']),
      /Unknown or operator-only Agent capability/,
    );

    // 4. browser:local (no Bearer header, same-origin loopback) succeeds and writes exclusively inside project.
    const ok = await post('capture.export', {
      projectId: project.id,
      mode: 'shot',
      format: 'png',
      page: 'overview',
      viewport: { width: 1000, height: 640 },
      dpr: 1,
      exportId: 'shot-check-1',
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.value.exportId, 'shot-check-1');
    assert.equal(ok.json.value.destination, 'exports/captures/shot-check-1');
    assert.equal(ok.json.value.outputs[0].path, 'exports/captures/shot-check-1/shot.png');
    assert.equal(ok.json.value.manifestPath, 'exports/captures/shot-check-1/capture-manifest.json');
    assert.equal(ok.json.value.partial, false);

    const pngBytes = await fs.readFile(path.join(project.root, ok.json.value.outputs[0].path));
    assert.ok(pngBytes.length > 1000);
    const manifestJson = await fs.readFile(path.join(project.root, ok.json.value.manifestPath), 'utf8');
    assert.ok(!manifestJson.includes(os.homedir()));
    assert.ok(!manifestJson.includes(project.root));

    // 5. Reusing an existing exportId is refused (never overwrites).
    const dup = await post('capture.export', {
      projectId: project.id,
      mode: 'shot',
      format: 'png',
      exportId: 'shot-check-1',
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.kind, 'conflict');

    // 6. Path-escaping exportId is rejected by schema / containment.
    const escapeAttempt = await post('capture.export', {
      projectId: project.id,
      mode: 'shot',
      format: 'png',
      exportId: '../outside',
    });
    assert.equal(escapeAttempt.status, 400);
    assert.equal(escapeAttempt.json.error.kind, 'invalid');

    // 7. rho.capture operation Skill is served through skill.list and skill.read with matching digest.
    const skills = await admin.call('skill.list', { projectId: project.id });
    const listed = skills.find(s => s.id === 'rho.capture');
    assert.ok(listed, 'rho.capture should appear in skill.list');
    assert.equal(listed.kind, 'operation');
    assert.equal(listed.mutable, false);
    assert.equal(listed.owner, 'rho');
    const read = await admin.call('skill.read', { projectId: project.id, skillId: 'rho.capture', expectedDigest: listed.digest });
    assert.equal(read.digest, listed.digest);
    assert.match(read.content, /rho capture doctor/);
    assert.match(read.content, /rho capture shot/);
    assert.match(read.content, /rho capture script/);
    assert.match(read.content, /rho capture motion/);
    assert.match(read.content, /rho capture replay/);
    assert.match(read.content, /capture\.export/);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('captureReplay falls back read-only to persisted Notebook trajectories when a project has no conversations', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-capture-nb-replay-'));
  const projDir = path.join(root, 'nb-only');
  await fs.mkdir(path.join(projDir, 'data'), { recursive: true });
  await fs.mkdir(path.join(projDir, '.rho', 'plugins', 'kernel'), { recursive: true });
  await fs.writeFile(path.join(projDir, 'data', 'series.csv'), 'year,ppm\n1959,315.97\n2024,424.61\n');
  const t0 = new Date('2026-12-01T10:00:00.000Z').toISOString();
  const t1 = new Date('2026-12-01T10:00:05.000Z').toISOString();
  await fs.writeFile(path.join(projDir, '.rho', 'plugins', 'kernel', 'state.json'), JSON.stringify({
    sessions: [],
    checkpoints: [],
    cells: [
      {
        cellId: 'k-nb-1', changeId: 'nb-c1', by: 'agent:promo001', sessionId: 'nb-sess-1', language: 'r',
        code: 'd <- read.csv("data/series.csv")\nnrow(d)', purpose: 'Load time series',
        queuedAt: t0, startedAt: t0, endedAt: t0, state: 'done', number: 1,
        outputs: [{ kind: 'stdout', text: '[1] 2\n' }], bytes: 6, kept: 6, cut: false, interrupt: null, problem: null,
        files: [{ path: 'data/series.csv', how: 'read' }],
      },
      {
        cellId: 'k-nb-2', changeId: 'nb-c2', by: 'agent:promo001', sessionId: 'nb-sess-1', language: 'r',
        code: 'mean(d$ppm)', purpose: 'Compute mean concentration',
        queuedAt: t1, startedAt: t1, endedAt: t1, state: 'done', number: 2,
        outputs: [{ kind: 'stdout', text: '[1] 370.29\n' }], bytes: 11, kept: 11, cut: false, interrupt: null, problem: null,
        files: [],
      },
    ],
  }, null, 2));

  const service = await new RhoService({
    root,
    stateDir: path.join(root, 'state'),
    coreBinary: '/missing',
    rscript: '/missing',
    example: false,
  }).start();

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.open', { path: 'nb-only' });
    const outDir = path.join(root, 'out');
    const replay = await captureReplay({
      baseUrl: service.url,
      projectId: project.id,
      projectName: 'nb-only',
      granularity: 'step',
      viewport: [1200, 760],
      dpr: 1,
      outputs: [{ path: path.join(outDir, 'nb-replay.png'), format: 'png' }],
      browser: sharedBrowserName,
      browserInstance: sharedBrowser,
      manifestPath: path.join(outDir, 'nb-replay.manifest.json'),
    });
    assert.equal(replay.manifest.mode, 'replay');
    assert.match(replay.manifest.replay?.conversationId ?? '', /^notebook:/, 'auto-selects notebook trajectory when no conversations exist');
    assert.equal(replay.manifest.partial, false, replay.manifest.partialReason);
    assert.ok((replay.manifest.replay?.points ?? 0) >= 3, 'step replay emits per-cell moments + final-now');
    assert.ok(replay.manifest.stages.every(s => s.settled), 'every replay moment settled cleanly');
    assert.deepEqual(replay.manifest.diagnostics.pageErrors, []);
    assert.deepEqual(replay.manifest.diagnostics.httpErrors, []);
  } finally {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
