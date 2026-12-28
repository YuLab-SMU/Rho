import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { buildCodeAssistPrompts, parseCodeAssistOutput } from '../dist/conversation/code.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';

test('conversation-code prompt builder and resilient output parser handle JSON and fenced code', () => {
  const prompts = buildCodeAssistPrompts({
    mode: 'generate',
    language: 'r',
    locale: 'zh-CN',
    intent: '统计 dge 各分组基因数',
    context: {
      variables: [{ name: 'dge', type: 'data.frame', size: '5 × 4', summary: 'gene, padj, log2FoldChange, status' }],
      recentCells: [{ number: 1, purpose: 'Prep DGE', code: 'dge$status <- "ok"', state: 'done', output: 'ok: 5' }],
    },
  });
  assert.match(prompts.system, /Simplified Chinese/);
  assert.match(prompts.user, /dge \(data\.frame, 5 × 4\)/);
  assert.match(prompts.user, /统计 dge 各分组基因数/);

  const parsedJson = parseCodeAssistOutput('```json\n{"code":"table(dge$status)","explanation":"按状态统计基因数量"}\n```', 'generate');
  assert.equal(parsedJson.code, 'table(dge$status)');
  assert.equal(parsedJson.explanation, '按状态统计基因数量');

  const parsedFence = parseCodeAssistOutput('计算分组均值：\n```r\naggregate(log2FoldChange ~ status, dge, mean)\n```', 'generate');
  assert.equal(parsedFence.code, 'aggregate(log2FoldChange ~ status, dge, mean)');
  assert.equal(parsedFence.explanation, '计算分组均值：');

  const parsedSuggest = parseCodeAssistOutput(JSON.stringify({
    suggestions: [
      { label: '按状态统计均值', intent: '计算各组 log2FoldChange 均值', code: 'aggregate(log2FoldChange ~ status, dge, mean)' },
      { label: '筛选显著基因', intent: '筛选 padj < 0.05 的行', code: 'subset(dge, padj < 0.05)' },
    ],
  }), 'suggest');
  assert.equal(parsedSuggest.suggestions?.length, 2);
  assert.equal(parsedSuggest.suggestions?.[0].label, '按状态统计均值');
});

test('Notebook dual-mode AI + Code composer: natural-language detection, AI next steps, reviewable code execution, and modal AI rewrite', { timeout: 90000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }

  const calls = [];
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-nb-ai-')));
  const service = new RhoService({
    root,
    stateDir: path.join(root, 'state'),
    example: false,
    coreBinary: '/missing',
    codeAssist: async (_project, req) => {
      calls.push(req);
      if (req.mode === 'suggest') {
        return {
          mode: 'suggest',
          suggestions: [
            {
              label: '筛选显著差异基因',
              intent: '筛选 padj < 0.05 的显著差异基因并打印',
              code: 'sig_dge <- dge[dge$padj < 0.05, ]\nprint(sig_dge)',
            },
            {
              label: '按状态汇总均值',
              intent: '按 status 汇总 log2FoldChange 平均值',
              code: 'aggregate(log2FoldChange ~ status, data = dge, FUN = mean)',
            },
          ],
          backend: 'acp:dsh',
          backendName: 'DeepSeek Harness',
          model: 'DeepSeek-V4.1-Flash',
          durationMs: 42,
        };
      }
      if (req.currentCode?.includes('cat("BASE")')) {
        return {
          mode: 'generate',
          code: 'cat("REWRITTEN_BY_AI\\n")',
          explanation: '按要求将输出改为 AI 改写标记',
          backend: 'acp:dsh',
          backendName: 'DeepSeek Harness',
          model: 'DeepSeek-V4.1-Flash',
          durationMs: 35,
        };
      }
      return {
        mode: 'generate',
        code: 'cat("AI_GEN_COUNT=", sum(dge$padj < 0.05), "\\n", sep = "")',
        explanation: '统计 dge 中 padj < 0.05 的显著基因个数',
        backend: 'acp:dsh',
        backendName: 'DeepSeek Harness',
        model: 'DeepSeek-V4.1-Flash',
        durationMs: 38,
      };
    },
  });
  t.after(async () => {
    await browser.close().catch(() => {});
    await service.close({ stopSessions: true }).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  await fs.mkdir(path.join(root, 'Study'));
  await service.start();
  const client = new CheckedClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await client.call('project.open', { path: 'Study' });

  const seed = await client.call('kernel.run', {
    projectId,
    language: 'r',
    purpose: 'Load toy DEG table',
    changeId: 'ai-seed-1',
    waitMs: 30000,
    code: [
      'dge <- data.frame(',
      '  gene = c("G1", "G2", "G3", "G4"),',
      '  padj = c(0.001, 0.02, 0.4, 0.004),',
      '  log2FoldChange = c(2.4, -1.8, 0.2, 3.1),',
      '  status = c("Up", "Down", "NS", "Up")',
      ')',
      'cat("BASE")',
    ].join('\n'),
  });
  if (seed.cell.state === 'failed' && /Rscript|not found/i.test(seed.cell.problem ?? '')) {
    return t.skip('Rscript unavailable');
  }
  assert.equal(seed.cell.state, 'done', seed.cell.problem ?? 'The R fixture must run before testing the UI.');

  const { catalog } = await client.call('observation.snapshot', { projectId });
  const nbComp = catalog.components.find(c => c.id === 'rho.notebook' && c.version === '1');
  await client.call('composition.apply', {
    projectId,
    compositionId: 'workspace',
    changeId: 'nb-only',
    expectedVersion: 0,
    operations: [{
      op: 'replace',
      rootId: 'g',
      nodes: [
        { id: 'g', kind: 'group', children: ['nb'] },
        { id: 'nb', kind: 'view', component: 'rho.notebook', version: nbComp.version, props: { title: 'Notebook' }, bindings: {} },
      ],
    }],
  });

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { localStorage.setItem('rho.language.v1', 'zh-CN'); });

  await page.goto(`${service.url}/#project=${projectId}&page=studio&workspace=workspace&panel=none`);
  const composer = page.locator('.nb-composer');
  await expect(composer).toBeVisible({ timeout: 20000 });

  // 1. Old fake-code placeholder `summary(dge)` is gone; clean natural-language prompt shown instead.
  await expect(composer).not.toContainText('summary(dge)');
  await expect(composer.locator('.cm-placeholder')).toContainText('输入 R 代码');

  const shotDir = process.env.RHO_NB_AI_SHOT_DIR;

  // 2. Typing natural language directly in Code mode surfaces 1-click "AI 生成 R 代码" shortcut.
  await composer.locator('.cm-content').click();
  await page.keyboard.type('统计显著基因个数');
  const detectBtn = composer.locator('.nb-ai-detect-btn');
  await expect(detectBtn).toBeVisible();
  await expect(detectBtn).toContainText('AI 生成 R 代码');
  if (shotDir) {
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotDir, 'nb-ai-00-nl-detect.png') });
  }
  await detectBtn.click();

  // A click dispatches the request. The review banner confirms receipt of the reply.
  const banner = composer.locator('.nb-ai-banner');
  await expect(banner).toBeVisible();

  // Backend received real live session variables (`dge`) + recent cells automatically!
  assert.equal(calls.length, 1);
  assert.ok(calls[0].context.variables.some(v => v.name === 'dge'), 'conversation.code must attach live dge variable');
  assert.equal(calls[0].context.recentCells.length, 1);

  // 3. Generated code is staged in Code mode with AI review banner (never auto-run blindly!).
  await expect(banner).toContainText('AI 已生成');
  await expect(banner).toContainText('DeepSeek Harness · DeepSeek-V4.1-Flash');
  await expect(composer.locator('.cm-content')).toContainText('AI_GEN_COUNT=');

  if (shotDir) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'nb-ai-01-generated.png') });
  }

  // Click Run to execute the AI-generated code in the live R kernel!
  await composer.getByRole('button', { name: '运行', exact: true }).click();
  await expect(page.locator('.nb-out.stdout', { hasText: 'AI_GEN_COUNT=3' })).toBeVisible({ timeout: 15000 });

  // 4. Switch to AI mode: shows live-context starter chips + "AI 推荐下一步" button.
  await composer.getByRole('tab', { name: 'AI' }).click();
  await expect(composer.locator('.nb-ai-input')).toBeVisible();
  await expect(composer.locator('.nb-ai-chip').first()).toContainText('dge');

  if (shotDir) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'nb-ai-02-aimode.png') });
  }

  // Click "AI 推荐下一步" -> loads LLM suggestions -> click one -> stages ready-to-run code!
  await composer.getByRole('button', { name: 'AI 推荐下一步' }).click();
  const llmChip = composer.getByRole('button', { name: '筛选显著差异基因' });
  await expect(llmChip).toBeVisible();
  await llmChip.click();
  await expect(composer.locator('.cm-content')).toContainText('sig_dge <- dge[dge$padj < 0.05, ]');

  // 5. Large Code Modal also supports "AI 改写" on existing cell!
  await page.locator('.nb-cell').first().getByRole('button', { name: '大窗编辑' }).click();
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'AI 改写' }).click();
  await modal.locator('.nb-modal-ai-bar input').fill('改成输出 REWRITTEN_BY_AI');
  await modal.locator('.nb-modal-ai-bar').getByRole('button', { name: '生成代码' }).click();
  await expect(modal.locator('.cm-content')).toContainText('REWRITTEN_BY_AI');
  await expect(modal.locator('.nb-ai-banner')).toContainText('AI 已生成');
  const modalBox = await modal.evaluate(el => ({
    bannerH: Math.round(el.querySelector('.nb-ai-banner')?.getBoundingClientRect().height ?? 0),
    editorH: Math.round(el.querySelector('.nb-modal-editor-wrap')?.getBoundingClientRect().height ?? 0),
  }));
  assert.ok(modalBox.bannerH > 20 && modalBox.bannerH <= 48, `modal AI banner should be a compact single strip: ${JSON.stringify(modalBox)}`);
  assert.ok(modalBox.editorH >= 150, `modal code editor must remain clearly visible below AI banner: ${JSON.stringify(modalBox)}`);
  if (shotDir) {
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotDir, 'nb-ai-03-modal-ai.png') });
  }
  await modal.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(modal).toBeHidden();

  // 6. Narrow viewport check in AI mode (ensure no horizontal overflow or crushed controls).
  await page.setViewportSize({ width: 520, height: 760 });
  await composer.getByRole('tab', { name: 'AI' }).click();
  await expect(composer.locator('.nb-ai-input')).toBeVisible();
  const narrowMetrics = await composer.evaluate(el => {
    const r = el.getBoundingClientRect();
    const go = el.querySelector('.nb-ai-go-btn')?.getBoundingClientRect();
    return {
      composerW: Math.round(r.width),
      overflowX: el.scrollWidth > el.clientWidth + 2,
      goVisible: !!go && go.width > 40 && go.right <= r.right + 2,
    };
  });
  assert.equal(narrowMetrics.overflowX, false, `narrow composer should not overflow horizontally: ${JSON.stringify(narrowMetrics)}`);
  assert.equal(narrowMetrics.goVisible, true, `narrow Generate button should fit inside composer: ${JSON.stringify(narrowMetrics)}`);
  if (shotDir) {
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotDir, 'nb-ai-04-narrow.png') });
  }

  assert.deepEqual(errors, []);
});
