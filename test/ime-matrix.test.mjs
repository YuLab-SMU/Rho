import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const pluginsRoot = path.resolve(repoRoot, '..', 'Rho-plugins');

test('static IME guardrails: no wall-clock 50ms heuristic, opt-in terminal Option-as-Meta, and uniform guards across key input files', async () => {
  const platformSrc = await fs.readFile(path.join(repoRoot, 'web', 'platform.ts'), 'utf8');
  assert.ok(platformSrc.includes('export function useImeGuard'), 'web/platform.ts must export useImeGuard');
  assert.ok(platformSrc.includes('export function createImeGuard'), 'web/platform.ts must export createImeGuard');
  assert.ok(platformSrc.includes('export function isDocumentImeCancelBlocked'), 'web/platform.ts must export isDocumentImeCancelBlocked');
  assert.ok(!platformSrc.includes('performance.now() - compositionEndAt < 50'), 'web/platform.ts must not rely on a brittle 50ms wall-clock heuristic');

  const terminalSrc = await fs.readFile(path.join(repoRoot, 'web', 'terminal.tsx'), 'utf8');
  assert.ok(!/macOptionIsMeta:\s*true\b/.test(terminalSrc), 'web/terminal.tsx must not hardcode macOptionIsMeta: true');

  const guardedRhoFiles = [
    'web/sticky-notes.tsx',
    'web/answer-board.tsx',
    'web/commands.tsx',
    'web/conversation.tsx',
    'web/graph.tsx',
    'web/agent-settings.tsx',
    'web/settings-menu.tsx',
    'web/choices.tsx',
    'web/project.tsx',
    'web/main.tsx',
    'web/shell/workspace.tsx',
    'web/shell/regions.tsx',
    'web/shell/layer.tsx',
    'web/ui/popover.tsx',
    'web/studio-process.tsx',
    'web/code-box.ts',
  ];
  for (const rel of guardedRhoFiles) {
    const src = await fs.readFile(path.join(repoRoot, rel), 'utf8');
    assert.ok(
      /useImeGuard|createImeGuard|isImeComposing|isDocumentImeCancelBlocked/.test(src),
      `${rel} must route Enter/Escape handling through shared IME guards`,
    );
  }

  // Ensure no unguarded bare Escape handlers remain in flagship interactive composers/dialogs
  // (allow `if (e.key === 'Escape') e.stopPropagation();` strictly inside an `isBlocked` early-return).
  const bareEscapeForbidden = [
    'web/sticky-notes.tsx',
    'web/answer-board.tsx',
    'web/commands.tsx',
    'web/choices.tsx',
    'web/project.tsx',
    'web/shell/workspace.tsx',
    'web/shell/regions.tsx',
    'web/shell/layer.tsx',
    'web/ui/popover.tsx',
    'web/agent-settings.tsx',
    'web/settings-menu.tsx',
  ];
  for (const rel of bareEscapeForbidden) {
    const src = await fs.readFile(path.join(repoRoot, rel), 'utf8');
    const stripped = src.replace(/if\s*\(\s*(?:e|event)\.key\s*===\s*'Escape'\s*\)\s*(?:e|event)\.stopPropagation\(\);/g, '');
    assert.ok(
      !/if\s*\(\s*(?:e|event)\.key\s*===\s*'Escape'\s*\)/.test(stripped),
      `${rel} contains an unguarded if (e.key === 'Escape') check`,
    );
  }

  // Verify Rho-plugins console/kernel/tables/figures UI guards when sibling checkout is present.
  try {
    const consoleUi = await fs.readFile(path.join(pluginsRoot, 'plugins/console/src/ui.tsx'), 'utf8');
    assert.ok(consoleUi.includes('onCompositionStart') && consoleUi.includes('onCompositionEnd'), 'plugin-console CommandLine must track composition');
    assert.ok(consoleUi.includes("placeholder = 'python3 analysis.py'"), 'plugin-console CommandLine must accept a project-aware placeholder prop');
    const codeBoxUi = await fs.readFile(path.join(pluginsRoot, 'plugins/kernel/src/ui-code-box.tsx'), 'utf8');
    assert.ok(codeBoxUi.includes('onCompositionStart') && codeBoxUi.includes('keyCode === 229'), 'plugin-kernel CodeBox fallback must guard composition & keyCode 229');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
});

test('real Chrome IME matrix (CommandPalette, AnswerBoard AskBox, StickyNoteComposer, Conversation) + cross-project notice isolation + R command placeholder', async t => {
  let launched;
  try {
    launched = await launchCaptureBrowser('auto');
  } catch {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ime-matrix-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  const rProj = path.join(projectsRoot, 'r-airq');
  await fs.mkdir(path.join(rProj, 'analysis'), { recursive: true });
  await fs.mkdir(path.join(rProj, 'results'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(rProj, 'analysis', 'ozone.R'), 'summary(airquality)\n', 'utf8');
  await fs.writeFile(path.join(rProj, 'results', 'model.rds'), 'RDS-BINARY', 'utf8');
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  await fs.writeFile(path.join(rProj, 'results', 'plot.png'), pngBytes);

  const service = await new RhoService({
    root: projectsRoot,
    stateDir,
    port: 0,
    example: true,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  const browser = launched.browser;
  const pageErrors = [];
  const consoleErrors = [];

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const airq = await admin.call('project.open', { path: 'r-airq' });
    await admin.call('project.openFile', { projectId: airq.id, path: 'analysis/ozone.R', compositionId: 'workspace', expectedVersion: 0, changeId: 'open-r-script' });
    const allProjects = await admin.call('project.list', {});
    const bike = allProjects.find(p => p.id !== airq.id);
    assert.ok(bike, 'bundled example project must exist alongside r-airq');

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    // 1. Command Palette: same-tick compositionend->Enter must NOT execute command, and composing Escape must NOT close dialog.
    await page.goto(`${service.url}/#project=${encodeURIComponent(bike.id)}&page=overview`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });
    await page.waitForSelector('.board-ask-button, button:has-text("Needs changes")', { timeout: 15000 });

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await page.waitForSelector('dialog.commands[open] input[role="combobox"]', { timeout: 5000 });

    const paletteResult = await page.evaluate(async () => {
      const dialog = document.querySelector('dialog.commands');
      const input = dialog?.querySelector('input[role="combobox"]');
      if (!dialog || !input) return { ok: false, reason: 'missing palette' };
      input.focus();

      // Same-tick Safari compositionend -> Enter
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'biji' }));
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '笔记' }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const openAfterImeEnter = dialog.hasAttribute('open');

      // Escape while composing + simulated native dialog cancel in same frame
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ceshi' }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      const cancelEv = new Event('cancel', { cancelable: true });
      const cancelAllowed = dialog.dispatchEvent(cancelEv);
      const openAfterImeEsc = dialog.hasAttribute('open') && cancelAllowed === false;

      // Wait two animation frames so frame-lock clears cleanly, then verify real Escape/cancel works
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const realCancelEv = new Event('cancel', { cancelable: true });
      const realCancelAllowed = dialog.dispatchEvent(realCancelEv);
      return { ok: true, openAfterImeEnter, openAfterImeEsc, realCancelAllowed };
    });
    assert.equal(paletteResult.ok, true);
    assert.equal(paletteResult.openAfterImeEnter, true, 'CommandPalette must NOT execute/close on same-tick compositionend->Enter');
    assert.equal(paletteResult.openAfterImeEsc, true, 'CommandPalette <dialog> must NOT cancel/close on IME Escape');
    assert.equal(paletteResult.realCancelAllowed, true, 'CommandPalette must still close on normal Escape in a later frame');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.commands[open]', { state: 'detached', timeout: 5000 }).catch(() => {});

    // 2. AnswerBoard AskBox: composing Escape must NOT destroy draft; same-tick compositionend->Enter must NOT submit.
    const askBtn = page.locator('.board-ask-button, button:has-text("Needs changes")').first();
    await askBtn.click();
    await page.waitForSelector('.board-ask-box textarea', { timeout: 5000 });
    await page.fill('.board-ask-box textarea', '中文草稿');

    const askResult = await page.evaluate(async () => {
      const ta = document.querySelector('.board-ask-box textarea');
      if (!ta) return { ok: false };
      ta.focus();
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhongwen' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
      const openAfterComposingEsc = !!document.querySelector('.board-ask-box textarea');

      // Same-tick compositionend -> Escape
      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      const openAfterSameTickEsc = !!document.querySelector('.board-ask-box textarea');

      // Same-tick compositionend -> Enter
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ceshi' }));
      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '测试' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const valueAfterImeEnter = document.querySelector('.board-ask-box textarea')?.value ?? null;

      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 50));
      const closedAfterRealEsc = !document.querySelector('.board-ask-box textarea');
      return { ok: true, openAfterComposingEsc, openAfterSameTickEsc, valueAfterImeEnter, closedAfterRealEsc };
    });
    assert.equal(askResult.ok, true);
    assert.equal(askResult.openAfterComposingEsc, true, 'AskBox must stay open on composing Escape');
    assert.equal(askResult.openAfterSameTickEsc, true, 'AskBox must stay open on same-tick compositionend->Escape');
    assert.equal(askResult.valueAfterImeEnter, '中文草稿', 'AskBox must not prematurely submit on same-tick compositionend->Enter');
    assert.equal(askResult.closedAfterRealEsc, true, 'AskBox must close on normal Escape');

    // 3. Conversation composer: composing Escape must NOT close Agent side panel; same-tick compositionend->Enter must NOT send.
    await page.locator('button.agent-toggle').click();
    await page.waitForSelector('#conversation-input', { timeout: 5000 });
    await page.fill('#conversation-input', '测试对话草稿');
    const convResult = await page.evaluate(async () => {
      const ta = document.getElementById('conversation-input');
      if (!ta) return { ok: false };
      ta.focus();
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ce' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
      const panelOpenAfterComposingEsc = !!document.getElementById('conversation-input');

      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '测' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const draftAfterImeEnter = document.getElementById('conversation-input')?.value ?? null;
      return { ok: true, panelOpenAfterComposingEsc, draftAfterImeEnter };
    });
    assert.equal(convResult.ok, true);
    assert.equal(convResult.panelOpenAfterComposingEsc, true, 'Window Escape handler must NOT close Agent panel while composing in #conversation-input');
    assert.equal(convResult.draftAfterImeEnter, '测试对话草稿', 'Conversation composer must NOT prematurely submit on same-tick compositionend->Enter');
    await page.locator('button.agent-toggle').click();

    // 4. StickyNoteComposer on media figure in r-airq Studio: same-tick compositionend->Enter & composing Escape must preserve draft without creating a note.
    await page.locator('.project-switcher-trigger').click();
    await page.locator('.project-switcher-item', { hasText: 'r-airq' }).click();
    await page.waitForSelector('button:has-text("plot.png")', { timeout: 10000 });
    await page.locator('button:has-text("plot.png")').first().click();
    await page.waitForSelector('button:has-text("Stick note")', { timeout: 10000 });
    await page.locator('button:has-text("Stick note")').first().click();
    await page.locator('.rho-sticky-main img').first().click({ force: true });
    await page.waitForSelector('.rho-postit-composer-input', { timeout: 5000 });
    await page.fill('.rho-postit-composer-input', '便签草稿');

    const beforeAnnotations = await admin.call('annotation.list', { projectId: airq.id });
    const stickyResult = await page.evaluate(async () => {
      const ta = document.querySelector('.rho-postit-composer-input');
      if (!ta) return { ok: false };
      ta.focus();

      // Same-tick compositionend -> Enter
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'bianqian' }));
      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '便签' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 80));
      const openAfterImeEnter = !!document.querySelector('.rho-postit-composer-input');

      // Composing Escape
      ta.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'quxiao' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
      const openAfterComposingEsc = !!document.querySelector('.rho-postit-composer-input');

      // Same-tick compositionend -> Escape
      ta.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      const openAfterSameTickEsc = !!document.querySelector('.rho-postit-composer-input');
      const valuePreserved = document.querySelector('.rho-postit-composer-input')?.value ?? null;

      // Real Escape in next frame discards cleanly
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 50));
      const closedAfterRealEsc = !document.querySelector('.rho-postit-composer-input');
      return { ok: true, openAfterImeEnter, openAfterComposingEsc, openAfterSameTickEsc, valuePreserved, closedAfterRealEsc };
    });
    const afterAnnotations = await admin.call('annotation.list', { projectId: airq.id });
    assert.equal(stickyResult.ok, true);
    assert.equal(stickyResult.openAfterImeEnter, true, 'StickyNoteComposer must NOT prematurely submit on same-tick compositionend->Enter');
    assert.equal(afterAnnotations.length, beforeAnnotations.length, 'No premature annotation may be persisted on IME Enter');
    assert.equal(stickyResult.openAfterComposingEsc, true, 'StickyNoteComposer must stay open on composing Escape');
    assert.equal(stickyResult.openAfterSameTickEsc, true, 'StickyNoteComposer must stay open on same-tick compositionend->Escape');
    assert.equal(stickyResult.valuePreserved, '便签草稿', 'StickyNoteComposer draft must remain intact');
    assert.equal(stickyResult.closedAfterRealEsc, true, 'StickyNoteComposer must close on normal Escape');

    // 5. Cross-project notice isolation: trigger unviewable binary (.rds) notice in r-airq, switch to bike-share via ProjectSwitcher, verify notice clears.
    await page.locator('button:has-text("Overview")').first().click();
    await page.waitForSelector('button:has-text("model.rds")', { timeout: 10000 });
    await page.locator('button:has-text("model.rds")').first().click();
    await page.waitForSelector('.notice-bar', { timeout: 5000 });
    const rdsNoticeText = await page.locator('.notice-bar').textContent();
    assert.match(rdsNoticeText ?? '', /model\.rds/);

    await page.locator('.project-switcher-trigger').click();
    await page.locator('.project-switcher-item', { hasText: /bike-share/i }).click();
    await page.waitForSelector('.board-ask-button, button:has-text("Needs changes")', { timeout: 10000 });
    await page.waitForSelector('.notice-bar', { state: 'detached', timeout: 2000 });
    const noticeCountAfterSwitch = await page.locator('.notice-bar').count();
    assert.equal(noticeCountAfterSwitch, 0, 'Switching projects must clear project-scoped notice banner');

    // 6. R project CommandLine placeholder must suggest Rscript instead of python3 analysis.py.
    const consolePage = await context.newPage();
    consolePage.on('pageerror', err => pageErrors.push(String(err)));
    await consolePage.goto(`${service.url}/#project=${encodeURIComponent(airq.id)}&page=console`, { waitUntil: 'domcontentloaded' });
    await consolePage.waitForSelector('.console-line textarea[placeholder="Rscript analysis/ozone.R"]', { timeout: 10000 });
    const consolePlaceholder = await consolePage.locator('.console-line textarea').getAttribute('placeholder');
    assert.equal(consolePlaceholder, 'Rscript analysis/ozone.R', 'R project console prompt should suggest Rscript');
    await consolePage.close();

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    const unexpectedConsole = consoleErrors.filter(e => !e.includes('404 (Not Found)'));
    assert.deepEqual(unexpectedConsole, [], `unexpected console errors: ${unexpectedConsole.join('; ')}`);
  } finally {
    await browser.close().catch(() => {});
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
