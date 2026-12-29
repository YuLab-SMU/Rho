import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';

test('project rail uses clean neutral default icons, a single New project entry, and a merged Settings + Connection control', { timeout: 60000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());

  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-rail-ux-')));
  let service;
  t.after(async () => {
    try { await service?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });

  service = await new RhoService({
    root,
    stateDir: join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  for (const name of ['测试', 'Mouse-KO-DGE', 'YuLab-Analysis', 'orb-rho-demo', 'co2-mauna-loa']) {
    await mkdir(join(root, name), { recursive: true });
    await admin.call('project.open', { path: name });
  }

  const context = await browser.newContext({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    viewport: { width: 1400, height: 860 },
  });
  const errors = [];
  context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    localStorage.setItem('rho.sidebar.rail.expanded.v1', '1');
  });

  await page.goto(service.url);
  await page.locator('.project-rail.expanded .rail-project').first().waitFor();

  // 1. Default project icons in expanded rail are calm neutral borderless folders (no random rainbow soup).
  const expandedAvatars = await page.locator('.project-rail.expanded .rail-avatar').evaluateAll(els =>
    els.map(el => ({
      classes: [...el.classList],
      text: el.textContent?.trim() ?? '',
    })),
  );
  assert.equal(expandedAvatars.length, 5);
  for (const avatar of expandedAvatars) {
    assert.ok(avatar.classes.includes('tone-neutral'), `expected neutral default tone, got ${avatar.classes.join(' ')}`);
    assert.ok(avatar.classes.includes('is-plain'), `expected plain borderless default folder in expanded rail, got ${avatar.classes.join(' ')}`);
  }

  // Collapsed rail uses clean neutral monogram squircles so projects stay distinct without names.
  await page.locator('.rail-expand-toggle').click();
  await page.locator('.project-rail:not(.expanded) .rail-avatar.is-monogram').first().waitFor();
  const collapsedAvatars = await page.locator('.project-rail:not(.expanded) .rail-avatar').evaluateAll(els =>
    els.map(el => ({
      classes: [...el.classList],
      text: el.textContent?.trim() ?? '',
    })),
  );
  assert.equal(collapsedAvatars.length, 5);
  for (const avatar of collapsedAvatars) {
    assert.ok(avatar.classes.includes('tone-neutral'));
    assert.ok(avatar.classes.includes('is-monogram'));
    assert.ok(avatar.text.length >= 1 && avatar.text.length <= 2, `expected 1-2 char monogram, got "${avatar.text}"`);
  }
  // Re-expand rail for remaining checks.
  await page.locator('.rail-expand-toggle').click();
  await page.locator('.project-rail.expanded').waitFor();

  // 2. Single New project entry on rail and Home (no duplicate Open folder button on main UI).
  assert.equal(await page.locator('.rail-create-actions button').count(), 1);
  assert.equal(await page.locator('.home-actions button').count(), 1);
  assert.equal(await page.getByRole('button', { name: '打开文件夹…' }).count(), 0);

  // Clicking the single New project button opens the unified Create project modal with inline icon picker + a single folder button.
  await page.locator('.rail-add-btn').click();
  const sheet = page.locator('dialog.project-sheet');
  await sheet.waitFor();
  await sheet.getByRole('button', { name: '选择文件夹…', exact: true }).waitFor();
  assert.equal(await sheet.getByRole('button', { name: '打开文件夹…', exact: true }).count(), 0);
  assert.equal(await sheet.locator('.project-folder-actions button').count(), 1);
  // Hidden avatar file input must not cause a horizontal scrollbar inside the modal.
  const sheetOverflow = await sheet.evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  assert.ok(sheetOverflow.scrollWidth <= sheetOverflow.clientWidth, `expected no horizontal overflow in project sheet, got ${JSON.stringify(sheetOverflow)}`);

  // Customize project icon & color inline during creation, then create project.
  await sheet.locator('.pa-inline-picker').click();
  const avatarPop = sheet.locator('.pa-popover');
  await avatarPop.waitFor();
  await avatarPop.locator('.pa-swatch.tone-iris').click();
  await avatarPop.getByRole('button', { name: 'DNA helix' }).click();
  await page.keyboard.press('Escape');
  await avatarPop.waitFor({ state: 'hidden' });
  // Escape only closed the avatar picker popover, keeping the Create project dialog open.
  assert.equal(await sheet.isVisible(), true);

  await sheet.locator('#sheet-input').fill('Custom-Genome');
  const customFolder = join(root, 'existing-materials');
  await mkdir(customFolder, { recursive: true });
  await writeFile(join(customFolder, 'counts.csv'), 'gene,v\nA,1\n');
  service.folderPicker.choose = async () => customFolder;
  await sheet.getByRole('button', { name: '选择文件夹…', exact: true }).click();
  const placement = sheet.getByRole('radiogroup', { name: '项目存放方式' });
  await placement.waitFor();
  // Even with a custom name and a non-empty folder, direct use stays the default so existing files are not hidden in an empty subfolder.
  assert.equal(await placement.getByRole('radio', { name: '直接使用这个文件夹' }).isChecked(), true);
  assert.equal(await placement.getByRole('radio', { name: '在其中新建子文件夹' }).isChecked(), false);
  await sheet.getByRole('button', { name: '创建项目', exact: true }).click();
  await sheet.waitFor({ state: 'hidden' });

  // Newly created project keeps the user's chosen Iris tone while other projects stay clean neutral.
  const customAvatar = page.locator('.rail-project', { hasText: 'Custom-Genome' }).locator('.rail-avatar');
  await customAvatar.waitFor();
  const customClasses = await customAvatar.evaluate(el => [...el.classList]);
  assert.ok(customClasses.includes('tone-iris'), `expected chosen tone-iris, got ${customClasses.join(' ')}`);
  assert.ok(!customClasses.includes('is-plain'), 'customized avatar should render its chosen badge');

  // 2b. Choosing a folder WITHOUT typing a project name works directly and defaults to the folder's name.
  await page.locator('.rail-add-btn').click();
  await sheet.waitFor();
  const folderOnly = join(root, 'folder-only-study');
  await mkdir(folderOnly, { recursive: true });
  await writeFile(join(folderOnly, 'readme.txt'), 'hello\n');
  service.folderPicker.choose = async () => folderOnly;
  await sheet.getByRole('button', { name: '选择文件夹…', exact: true }).click();
  await sheet.getByRole('radiogroup', { name: '项目存放方式' }).waitFor();
  assert.equal(await sheet.locator('#sheet-input').inputValue(), '');
  assert.equal(await sheet.locator('#sheet-input').getAttribute('placeholder'), 'folder-only-study');
  assert.equal(await sheet.getByRole('button', { name: '创建项目', exact: true }).isEnabled(), true);
  await sheet.getByRole('button', { name: '创建项目', exact: true }).click();
  await sheet.waitFor({ state: 'hidden' });
  await page.locator('.rail-project', { hasText: 'folder-only-study' }).waitFor();

  // 2c. Filling only a project name WITHOUT choosing a folder falls back to the service default location.
  await page.locator('.rail-add-btn').click();
  await sheet.waitFor();
  await sheet.locator('.project-folder-prompt', { hasText: '默认位置' }).waitFor();
  await sheet.locator('#sheet-input').fill('Quick-Default-Study');
  await sheet.locator('.project-path-preview code', { hasText: 'Quick-Default-Study' }).waitFor();
  assert.equal(await sheet.getByRole('button', { name: '创建项目', exact: true }).isEnabled(), true);
  await sheet.getByRole('button', { name: '创建项目', exact: true }).click();
  await sheet.waitFor({ state: 'hidden' });
  await page.locator('.rail-project', { hasText: 'Quick-Default-Study' }).waitFor();

  // 3. Connected and Settings & tools are merged into one control on the rail.
  assert.equal(await page.locator('.rail-connect-btn').count(), 0);
  const merged = page.locator('.rail-settings-btn.live');
  await merged.waitFor();
  assert.equal(await merged.getAttribute('data-rho-connection'), 'live');

  // Opening Settings & tools shows the integrated live Connection strip at the top, and clicking it opens Connection & access.
  await merged.click();
  const toolsPop = page.locator('.nav-tools-pop');
  await toolsPop.waitFor();
  const connStrip = toolsPop.locator('.nav-tools-conn-main');
  await connStrip.waitFor();
  assert.match(await connStrip.innerText(), /已连接/);
  await connStrip.click();
  await page.locator('.connect-service-strip.live').waitFor();
  await page.getByRole('heading', { name: '外部 Agent', exact: true }).waitFor();

  assert.deepEqual(errors, []);
});
