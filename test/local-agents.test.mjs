import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { detectLocalAgents } from '../dist/local-agents.js';
import { standIn } from './support/stand-in.mjs';

test('detectLocalAgents classifies configured desktop/CLI agents vs bare binaries without running them', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-local-agents-'));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const apps = path.join(root, 'Applications');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(bin, { recursive: true });
  await fs.mkdir(apps, { recursive: true });

  // Stand-in executables that would create a marker file if accidentally executed.
  const ranMarker = path.join(root, 'SHOULD_NOT_RUN');
  const trap = `require('node:fs').writeFileSync(${JSON.stringify(ranMarker)}, 'ran');\n`;
  const claude = await standIn(path.join(bin, 'claude'), trap);
  const hermes = await standIn(path.join(bin, 'hermes'), trap);
  const dsh = await standIn(path.join(bin, 'dsh'), trap);

  // Configure Claude Code (settings.json + rho skill), Antigravity (desktop app + brain dir),
  // WorkBuddy (projects dir), and DeepSeek Harness (desktop + acp profile).
  // Leave Hermes as a bare CLI binary with NO config folder.
  await fs.mkdir(path.join(home, '.claude', 'skills', 'rho'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'settings.json'), '{}');
  await fs.writeFile(path.join(home, '.claude', 'skills', 'rho', 'SKILL.md'), '---\nname: rho\n---\n');

  await fs.mkdir(path.join(apps, 'Antigravity.app'), { recursive: true });
  await fs.mkdir(path.join(home, '.gemini', 'antigravity', 'brain', 'sess-1'), { recursive: true });

  await fs.mkdir(path.join(home, '.workbuddy', 'projects', 'p1'), { recursive: true });

  await fs.mkdir(path.join(home, '.dsh', 'profiles', 'desktop'), { recursive: true });
  await fs.mkdir(path.join(home, '.dsh', 'profiles', 'acp'), { recursive: true });
  await fs.writeFile(path.join(home, '.dsh', 'profiles', 'acp', 'package.json'), '{}');

  try {
    const env = { HOME: home, PATH: bin };
    const found = detectLocalAgents({
      env,
      platform: 'darwin',
      home,
      appRoots: [apps],
      claudeExecutable: claude,
      added: [{ backend: 'acp:dsh', command: { file: path.resolve(dsh), args: ['acp'] } }],
    });
    const byId = new Map(found.map(a => [a.id, a]));

    // Zero executables may be spawned during cold-read detection.
    await assert.rejects(fs.stat(ranMarker), { code: 'ENOENT' });

    const c = byId.get('claude-code');
    assert.ok(c);
    assert.equal(c.configured, true);
    assert.equal(c.hasRhoSkill, true);
    assert.equal(c.directConnect, 'claude-code');
    assert.equal(c.panelBackend, 'claude-acp');

    const ag = byId.get('antigravity');
    assert.ok(ag);
    assert.equal(ag.kind, 'desktop');
    assert.equal(ag.configured, true);
    assert.equal(ag.panelBackend, null);

    // Having ~/.gemini/antigravity must NOT falsely report Gemini CLI as configured.
    assert.equal(byId.get('gemini-cli'), undefined);

    const wb = byId.get('workbuddy');
    assert.ok(wb);
    assert.equal(wb.configured, true);
    assert.equal(wb.acpCommand, undefined);

    const harness = byId.get('deepseek-harness');
    assert.ok(harness);
    assert.equal(harness.configured, true);
    assert.equal(harness.panelBackend, 'acp:dsh');
    assert.deepEqual(harness.acpCommand?.map(p => p.toLowerCase()), [path.resolve(dsh).toLowerCase(), 'acp']);

    const h = byId.get('hermes');
    assert.ok(h);
    assert.equal(h.configured, false, 'bare binary without config stays unconfigured');
    assert.deepEqual(h.acpCommand?.map(p => p.toLowerCase()), [path.resolve(hermes).toLowerCase(), 'acp']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
