import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { captureUiContext } from '../dist/ui-context.js';
import { conversationAgentName, workSessions } from '../dist/external-work.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { clearLocalSkillCache } from '@rho-workspace/plugin-agent/local-skills';

async function writeSkill(dir, name, description, body) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${name}\n\n${body}\n`,
    'utf8',
  );
}

test('agent.skills.* is local-machine only, captureUiContext never leaks raw conversation-<id>, and conversationAgentName preserves ACP & cross-Agent origin', async () => {
  const prevHome = process.env.HOME;
  const prevCodex = process.env.CODEX_HOME;
  const prevClaude = process.env.CLAUDE_CONFIG_DIR;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-skills-api-')));
  const fakeHome = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  const projectsRoot = path.join(root, 'projects');
  await fs.mkdir(projectsRoot, { recursive: true });

  await writeSkill(path.join(fakeHome, '.codex/skills/xinye-plot'), 'xinye-plot', 'Publication single-cell plotting · 单细胞绘图', 'Use ggplot2 and Seurat.');
  await writeSkill(path.join(fakeHome, '.agents/skills/get-paper'), 'get-paper', 'Search PubMed & download biomedical literature · 下载科研文献', 'Use get-paper CLI.');
  await writeSkill(path.join(fakeHome, '.codebuddy/skills/sc-umap'), 'sc-umap', '绘制单细胞 UMAP 图', 'Run UMAP clustering.');

  process.env.HOME = fakeHome;
  process.env.CODEX_HOME = path.join(fakeHome, '.codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(fakeHome, '.claude');
  clearLocalSkillCache();

  const service = await new RhoService({ root: projectsRoot, stateDir }).start();
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: 'bio-skills-api' });
    const localBrowser = new BrowserClient({ url: service.url });

    // Local browser can list & read installed Agent skills coldly.
    const listed = await localBrowser.call('agent.skills.list', { projectId: project.id });
    const names = listed.skills.map(s => s.name);
    assert.ok(names.includes('xinye-plot'));
    assert.ok(names.includes('get-paper'));
    assert.ok(names.includes('sc-umap'));
    const getPaper = listed.skills.find(s => s.name === 'get-paper');
    const read = await localBrowser.call('agent.skills.read', { projectId: project.id, id: getPaper.id });
    assert.match(read.content, /Use get-paper CLI/);
    assert.equal(read.truncated, false);

    // Narrowed --pair browser link CANNOT access host local skills.
    const pairing = await admin.call('session.browser.pair', {});
    const paired = await fetch(service.url + '/api/browser/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: service.url },
      body: JSON.stringify({ code: pairing.code }),
    }).then(r => r.json());
    assert.ok(!paired.value.methods.includes('agent.skills.list'));
    assert.ok(!paired.value.methods.includes('agent.skills.read'));
    const pairedBrowser = new BrowserClient({ url: service.url, ...paired.value });
    await assert.rejects(pairedBrowser.call('agent.skills.list', { projectId: project.id }), e => e.error?.kind === 'unauthorized');

    // External Agent grant NEVER receives agent.skills.* and cannot request or invoke them.
    const conn = await service.agentConnection(project.id, 'ext-agent', path.join(root, 'agent.json'));
    assert.ok(conn.methods.every(m => !m.startsWith('agent.skills.')));
    await assert.rejects(service.agentConnection(project.id, 'ext-skills', path.join(root, 'bad-agent.json'), ['agent.skills.list']));
    const agent = await RhoClient.fromFile(path.join(root, 'agent.json'));
    await assert.rejects(agent.call('agent.skills.list', { projectId: project.id }));

    // captureUiContext replaces raw conversation-<hex> with human-readable label.
    const uiCtx = await captureUiContext(
      project,
      { page: 'studio', compositionId: 'conversation-bef0c07ebc68a261a695de6ba7c00339489f65ddc3d09f371ee2c552844461' },
      async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
      { maxUiContextBytes: 4096, maxUiContextViews: 8 },
    );
    assert.equal(uiCtx.workspace.title, 'Conversation Studio');
    assert.equal(uiCtx.workspace.compositionId, 'conversation-bef0c07ebc68a261a695de6ba7c00339489f65ddc3d09f371ee2c552844461');

    // conversationAgentName resolves generic ACP backends & preserves origin for cross-Agent forks.
    assert.equal(conversationAgentName({ client: 'acp', backend: 'acp:antigravity', adapter: null, origin: null }), 'Antigravity');
    assert.equal(conversationAgentName({ client: 'acp', backend: 'acp:opencode', adapter: null, origin: null }), 'OpenCode');
    assert.equal(conversationAgentName({ client: 'acp', backend: 'acp:deepseek', adapter: { name: 'deepseek-harness-acp' }, origin: null }), 'DeepSeek Harness');
    const sessions = workSessions([
      {
        conversationId: 'c-fork-1',
        title: 'Antigravity UMAP discussion',
        client: 'codex',
        backend: 'codex-acp',
        principal: null,
        createdAt: '2026-12-14T10:00:00Z',
        updatedAt: '2026-12-14T10:05:00Z',
        version: 1,
        turns: 2,
        state: 'completed',
        lastAt: '2026-12-14T10:05:00Z',
        origin: { producer: 'antigravity', where: 'Antigravity', mode: 'context-fork' },
      },
    ], []);
    assert.equal(sessions[0].agent, 'Codex');
    assert.equal(sessions[0].origin?.producer, 'antigravity');
  } finally {
    await service.close();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevCodex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prevCodex;
    if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevClaude;
    clearLocalSkillCache();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Chrome E2E: RECORDED ANSWERS has zero overlap across 24 items, Skills workbench lists installed skills with Use in chat, and Composer autocomplete is IME-safe & dialect-aware', async () => {
  const prevHome = process.env.HOME;
  const prevCodex = process.env.CODEX_HOME;
  const prevClaude = process.env.CLAUDE_CONFIG_DIR;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-skills-ui-')));
  const fakeHome = path.join(root, 'home');
  const stateDir = path.join(root, 'state');
  const projectsRoot = path.join(root, 'projects');
  await fs.mkdir(projectsRoot, { recursive: true });

  await writeSkill(path.join(fakeHome, '.codex/skills/xinye-plot'), 'xinye-plot', 'Publication single-cell plotting · 单细胞精美绘图工具', 'Generate UMAP and volcano plots.');
  await writeSkill(path.join(fakeHome, '.agents/skills/get-paper'), 'get-paper', 'Search PubMed & download biomedical literature · 下载科研文献', 'Download papers cleanly.');
  await writeSkill(path.join(fakeHome, '.codebuddy/skills/sc-umap'), 'sc-umap', 'Single-cell UMAP pipeline · 绘制单细胞 UMAP 图', 'Run Scanpy or Seurat UMAP.');

  process.env.HOME = fakeHome;
  process.env.CODEX_HOME = path.join(fakeHome, '.codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(fakeHome, '.claude');
  clearLocalSkillCache();

  const service = await new RhoService({ root: projectsRoot, stateDir, port: 0, coreBinary: '/missing', rscript: '/missing', agentBackend: 'codex-acp' }).start();
  let browser;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.create', { name: '01-liu-project' });

    // Seed 4 real Codex rollouts × 7 turns each (= 28 turns, exceeding Overview's max-height 420px
    // popover) + interleaved Guardian assessment prompts (which MUST be filtered out).
    const codexDay = path.join(fakeHome, '.codex/sessions/2026/12/14');
    await fs.mkdir(codexDay, { recursive: true });
    for (let s = 0; s < 4; s++) {
      const sid = `019a0000-0000-7000-8000-00000000022${s}`;
      const lines = [
        { timestamp: `2026-12-14T1${s}:00:00Z`, type: 'session_meta', payload: { id: sid, cwd: project.root, originator: 'codex_cli_rs', thread_source: 'user' } },
      ];
      if (s === 0) {
        // Guardian internal assessment prompt — must NOT appear in RECORDED ANSWERS!
        lines.push(
          { timestamp: '2026-12-14T10:00:10Z', type: 'event_msg', payload: { type: 'user_message', message: 'The following is the Codex agent history added since your last approval assessment. Continue the same review...' } },
          { timestamp: '2026-12-14T10:00:12Z', type: 'event_msg', payload: { type: 'agent_message', message: 'Approved.' } },
          { timestamp: '2026-12-14T10:00:13Z', type: 'event_msg', payload: { type: 'task_complete' } },
        );
      }
      for (let i = 1; i <= 7; i++) {
        const idx = s * 7 + i;
        const minute = String(i * 5).padStart(2, '0');
        lines.push(
          { timestamp: `2026-12-14T1${s}:${minute}:00Z`, type: 'event_msg', payload: { type: 'user_message', message: `问题 #${idx}：这是一个比较长的科研分析问题，用于验证 Recorded answers 下拉列表中超过二十条记录时绝对不会出现多行文字重叠的问题 (${idx})` } },
          { timestamp: `2026-12-14T1${s}:${minute}:10Z`, type: 'event_msg', payload: { type: 'agent_message', message: `已完成第 ${idx} 项单细胞富集分析检查。` } },
          { timestamp: `2026-12-14T1${s}:${minute}:12Z`, type: 'event_msg', payload: { type: 'task_complete' } },
        );
      }
      await fs.writeFile(
        path.join(codexDay, `rollout-2026-12-14T1${s}-00-00-${sid}.jsonl`),
        lines.map(l => JSON.stringify(l)).join('\n') + '\n',
        'utf8',
      );
    }

    // Seed a cross-Agent context-fork Rho conversation (Antigravity -> Codex) with a raw historical conversation-<hex> uiContext to verify UI cleanup + origin provenance.
    const records = service.plugins.records.get(project.id).conversations;
    const convId = 'c-f000001122334455';
    await records.replaceIndex({
      format: 1,
      conversations: [{
        conversationId: convId,
        changeId: 'chg-fork-1',
        requestDigest: '0'.repeat(64),
        title: 'Antigravity 单细胞分析对话',
        client: 'codex',
        backend: 'codex-acp',
        principal: null,
        createdAt: '2026-12-14T14:00:00.000Z',
        updatedAt: '2026-12-14T14:01:00.000Z',
        version: 2,
        turns: 1,
        state: 'completed',
        lastAt: '2026-12-14T14:01:00.000Z',
        listed: 2,
        turnLimit: false,
        waitingPermission: false,
        agentTitle: null,
        adapter: null,
        model: 'gpt-5',
        config: {},
        usage: null,
        costUsd: null,
        sessionId: null,
        trashedAt: null,
        origin: { producer: 'antigravity', where: 'Antigravity', copyOf: 'agy-123', mode: 'context-fork' },
      }],
    });
    await records.write({
      format: 2,
      id: convId,
      changeId: 'chg-fork-1',
      requestDigest: '0'.repeat(64),
      backend: 'codex-acp',
      client: 'codex',
      nativeSessionId: null,
      confirmed: true,
      principal: null,
      title: 'Antigravity 单细胞分析对话',
      createdAt: '2026-12-14T12:00:00.000Z',
      createdBy: 'browser:local',
      updatedAt: '2026-12-14T12:01:00.000Z',
      version: 2,
      origin: { producer: 'antigravity', sessionId: 'agy-123', where: 'Antigravity', copy: true, mode: 'context-fork' },
      turns: [{
        id: 't1',
        changeId: 'chg-fork-1',
        requestDigest: '0'.repeat(64),
        by: 'browser:local',
        text: '请用 $xinye-plot 绘制单细胞 UMAP 图',
        sentAt: '2026-12-14T12:00:00.000Z',
        startedAt: '2026-12-14T12:00:01.000Z',
        endedAt: '2026-12-14T12:00:25.000Z',
        state: 'completed',
        pid: null,
        model: 'gpt-5',
        stop: null,
        exit: null,
        steps: [
          { kind: 'tool', id: 's1', at: '2026-12-14T12:00:05.000Z', tool: 'Read', toolKind: 'read', detail: path.join(fakeHome, '.codex/skills/xinye-plot/SKILL.md'), outcome: 'returned' },
          { kind: 'text', id: 'm1', at: '2026-12-14T12:00:25.000Z', text: '已加载 xinye-plot skill 并完成绘图。' },
        ],
        omitted: 0,
        retry: null,
        result: { isError: false, kind: 'acp', reason: 'end_turn', steps: null, durationMs: 24000, costUsd: null, message: null },
        problem: null,
        uiContext: {
          page: 'studio',
          capturedAt: '2026-12-14T12:00:00.000Z',
          project: { id: project.id, name: '01-liu-project' },
          workspace: {
            compositionId: 'conversation-' + convId,
            title: 'conversation-bef0c07ebc68a261a695de6ba7c00339489f65ddc3d09f371ee2c552844461',
            observedVersion: null,
            currentVersion: null,
            state: 'derived',
            empty: null,
            viewCount: null,
            omittedViews: 0,
            views: [],
          },
        },
      }],
    }, 0);

    const shotDir = process.env.RHO_SCREENSHOT_DIR || '';
    const snap = async (page, fileName) => {
      if (!shotDir) return;
      await fs.mkdir(shotDir, { recursive: true });
      await page.screenshot({ path: path.join(shotDir, fileName), fullPage: false });
    };

    const launched = await launchCaptureBrowser();
    browser = launched.browser;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(String(err)));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.goto(`${service.url}/#project=${encodeURIComponent(project.id)}&page=overview`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });
    await page.waitForSelector('.board-turn-trigger', { timeout: 15000 });

    // 1. Open RECORDED ANSWERS popover and verify zero overlap across all 25 rows + zero Guardian leakage.
    await page.click('.board-turn-trigger');
    await page.waitForSelector('.board-turn-pop .board-turn-option', { timeout: 5000 });
    await page.waitForTimeout(260);
    await snap(page, '01-recorded-answers-popover.png');

    const popAudit = await page.evaluate(() => {
      const list = document.querySelector('.board-turn-pop-list');
      const opts = [...document.querySelectorAll('.board-turn-pop .board-turn-option')];
      const rects = opts.map(el => el.getBoundingClientRect());
      let overlaps = 0;
      let minHeight = Infinity;
      for (let i = 0; i < rects.length; i++) {
        minHeight = Math.min(minHeight, rects[i].height);
        if (i + 1 < rects.length && rects[i].bottom > rects[i + 1].top + 1) overlaps++;
      }
      const texts = opts.map(el => el.textContent || '');
      const hasGuardian = texts.some(t => t.includes('last approval assessment'));
      return {
        count: opts.length,
        overlaps,
        minHeight: Math.round(minHeight),
        scrollable: !!list && list.scrollHeight > list.clientHeight + 20,
        hasGuardian,
      };
    });
    assert.equal(popAudit.overlaps, 0, 'RECORDED ANSWERS rows must have zero vertical overlap');
    assert.ok(popAudit.minHeight >= 40, `each row must retain natural height (got ${popAudit.minHeight}px)`);
    assert.equal(popAudit.scrollable, true, 'RECORDED ANSWERS list must scroll smoothly instead of squashing');
    assert.equal(popAudit.hasGuardian, false, 'Codex Guardian assessment prompt must be filtered out');
    assert.ok(popAudit.count >= 24, `expected >= 24 recorded answers, got ${popAudit.count}`);
    await page.keyboard.press('Escape');

    // 2. Open the seeded cross-Agent context-fork conversation in Agent panel:
    //    verify no raw 64-hex `conversation-...` leak, `Used skill xinye-plot` in Worked summary,
    //    highlighted `$xinye-plot` pill, and `From Antigravity` origin badge!
    await page.locator('.nav-session', { hasText: 'Antigravity 单细胞分析对话' }).click();
    await page.waitForSelector('.conversation-turns', { timeout: 8000 });
    await page.waitForTimeout(250);
    const convAudit = await page.evaluate(() => {
      const place = document.querySelector('.turn-place')?.textContent?.trim() ?? '';
      const worked = document.querySelector('.turn-work-said')?.textContent?.trim() ?? '';
      const skillPill = document.querySelector('.user-skill-token')?.textContent?.trim() ?? '';
      const originTag = document.querySelector('.conversation-head .conv-origin-tag')?.textContent?.trim() ?? '';
      return { place, worked, skillPill, originTag };
    });
    assert.equal(convAudit.place, 'Studio', 'historical raw conversation-<64-hex> must collapse cleanly to Studio');
    assert.match(convAudit.worked, /Used skill xinye-plot/, 'reading SKILL.md must surface Used skill xinye-plot');
    assert.equal(convAudit.skillPill, '$xinye-plot', 'user bubble must highlight $xinye-plot token');
    assert.equal(convAudit.originTag, 'From Antigravity', 'cross-Agent context-fork header must show From Antigravity');

    // 3. Test Composer `/` and `$` autocomplete + Chinese keyword search + Codex `$skill` dialect normalization + CJK IME safety!
    const input = page.locator('#conversation-input');
    await input.click();
    await input.type('/文献');
    await page.waitForSelector('.composer-ac-pop .composer-ac-item', { timeout: 5000 });
    await page.waitForTimeout(220);
    await snap(page, '02-composer-skill-autocomplete.png');

    const acMatch = await page.locator('.composer-ac-pop .composer-ac-token').first().textContent();
    assert.equal(acMatch, '$get-paper', 'typing /文献 in a Codex conversation must match get-paper and normalize to $get-paper');

    // CJK IME safety: composing Enter must NOT select/insert or submit while composing!
    const imeSafe = await page.evaluate(() => {
      const ta = document.getElementById('conversation-input');
      ta.focus();
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'wenxian' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      const valDuringCompose = ta.value;
      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const valSameTick = ta.value;
      return { valDuringCompose, valSameTick };
    });
    assert.equal(imeSafe.valDuringCompose, '/文献');
    assert.equal(imeSafe.valSameTick, '/文献');

    // After composition settles, real Enter inserts `$get-paper ` without sending the message.
    await page.waitForTimeout(60);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.equal(await input.inputValue(), '$get-paper ');

    // 4. Open `Skills` workbench from Settings & tools -> verify Installed Agent Skills opens directly (not empty!),
    //    search Chinese keyword `绘图`, preview SKILL.md, click `Use in chat`!
    await page.locator('.nav-tools-trigger').click();
    await page.locator('.nav-tools-pop').getByRole('menuitem', { name: 'Skills', exact: true }).click();
    await page.waitForSelector('.skills-row', { timeout: 8000 });
    await page.waitForTimeout(250);
    await snap(page, '03-skills-workbench.png');

    const detail = page.locator('.skills-detail');
    async function checkActions(label, skill, body) {
      const trigger = detail.getByRole('button', { name: 'More skill actions', exact: true });
      const menu = page.getByRole('menu', { name: label, exact: true });
      await trigger.click();
      await menu.waitFor();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      await trigger.click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        menu.getByRole('menuitem', { name: 'Download SKILL.md', exact: true }).click(),
      ]);
      await menu.waitFor({ state: 'hidden' });
      assert.equal(download.suggestedFilename(), skill + '-SKILL.md');
      assert.ok((await fs.readFile(await download.path(), 'utf8')).includes(body));
    }
    await page.locator('[aria-label="Built-in Rho skills"] .skills-row').first().click();
    await detail.getByRole('button', { name: 'Source', exact: true }).click();
    await detail.locator('.sw-editor-filepath').waitFor();
    await detail.locator('.sw-back-btn').click();

    await page.locator('.sw-new-btn').click();
    await page.locator('#sw-edit-name').fill('verify-daily');
    await page.locator('#sw-edit-desc').fill('Build "daily" charts');
    await page.locator('.sw-body-textarea').fill('Check the daily table.');
    await detail.getByRole('button', { name: 'Create skill', exact: true }).click();
    const edit = detail.getByRole('button', { name: 'Edit SKILL.md', exact: true });
    await edit.click();
    assert.equal(await page.locator('#sw-edit-desc').inputValue(), 'Build "daily" charts');
    assert.equal((await page.locator('.sw-body-textarea').inputValue()).trim(), 'Check the daily table.');
    await page.locator('.sw-body-textarea').fill('Verify the daily chart.');
    await detail.getByRole('button', { name: 'Save changes', exact: true }).click();
    await detail.locator('.skills-md').getByText('Verify the daily chart.', { exact: true }).waitFor();
    await checkActions('Project skill actions', 'verify-daily', 'Verify the daily chart.');
    await snap(page, '03a-project-skill.png');
    await detail.locator('.sw-back-btn').click();

    await page.locator('.skills-search input').fill('绘图');
    await page.waitForTimeout(150);
    const filteredSkill = await page.locator('.skills-list .skills-row strong').first().textContent();
    assert.equal(filteredSkill, 'xinye-plot');
    await page.locator('.skills-list .skills-row').first().click();
    await page.waitForSelector('.skills-detail .skills-md', { timeout: 5000 });
    await checkActions('Skill actions', 'xinye-plot', 'Generate UMAP and volcano plots.');
    await page.locator('.skills-detail button', { hasText: 'Use in chat' }).click();
    await page.waitForTimeout(180);
    assert.match(await input.inputValue(), /\$xinye-plot /);

    const carried = await input.inputValue();

    // 5. Responsive layout & zero-overflow check at 1024, 768, and 390 CSS px.
    for (const [w, h] of [[1024, 768], [768, 1024], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      if (w === 390) {
        await page.locator('dialog.context-sheet[open]').waitFor();
        assert.equal(await page.locator('.inspector-pane.side-panel').count(), 0, 'sheet replaces the desktop panel immediately');
        assert.equal(await input.count(), 1, 'one composer across the breakpoint');
        assert.equal(await input.inputValue(), carried, 'the unsent Skill prompt stays in the composer');
      }
      await page.waitForTimeout(220);
      if (w === 390) {
        await snap(page, '04-mobile-390-skills.png');
        const visible = await input.evaluate(el => ({
          height: el.clientHeight, line: parseFloat(getComputedStyle(el).lineHeight), text: el.value
        }));
        assert.equal(visible.text, carried);
        assert.ok(visible.height >= visible.line, 'at least one full line of the restored prompt is visible');
      }
      const audit = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const overflow = document.documentElement.scrollWidth - vw;
        const offenders = [];
        if (overflow > 1) {
          for (const el of document.querySelectorAll('*')) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.right > vw + 1) offenders.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')}:${Math.round(r.right - vw)}`);
          }
        }
        return { overflow, offenders: offenders.slice(0, 6) };
      });
      assert.ok(audit.overflow <= 1, `horizontal overflow ${audit.overflow}px at ${w}x${h} (${audit.offenders.join(', ')})`);
    }

    assert.deepEqual(errors, [], `unexpected console/page errors: ${errors.join('; ')}`);
  } finally {
    await browser?.close();
    await service.close();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevCodex === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prevCodex;
    if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevClaude;
    clearLocalSkillCache();
    await fs.rm(root, { recursive: true, force: true });
  }
});
