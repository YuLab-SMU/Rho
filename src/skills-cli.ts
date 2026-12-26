import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const THIN_SKILL_STUB_MAX_BYTES = 2500;
export const THIN_SKILL_MODE_MARKER = '<!-- rho-skill-mode: stub -->';

export interface ShippedSkillReference {
  name: string;
  file: string;
  bytes: number;
}

export interface ShippedOperationSkill {
  id: string;
  dir: string;
  name: string;
  description: string;
  file: string;
  bytes: number;
}

export interface ShippedSkillCatalog {
  version: string;
  root: string;
  rootSkill: {
    id: 'rho';
    name: string;
    description: string;
    file: 'SKILL.md';
    bytes: number;
  };
  references: ShippedSkillReference[];
  operations: ShippedOperationSkill[];
}

const skillsUsage = `Read canonical Rho Skills and reference docs directly from this installation (cold, zero-daemon):
  rho skills list [--json]
  rho skills get <skill-id> [--reference <topic>] [--json]

Examples:
  rho skills list
  rho skills get rho
  rho skills get rho --reference tools
  rho skills get rho.work-graph
`;

function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function parseFrontmatter(text: string): { name?: string; description?: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const block = match[1]!;
  const name = block.match(/^name:\s*(.+?)\s*$/m)?.[1]?.replace(/^["']|["']$/g, '');
  const description = block.match(/^description:\s*(.+?)\s*$/m)?.[1]?.replace(/^["']|["']$/g, '');
  return { name, description };
}

export function packageRootFromSkillsCli(): string {
  return path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
}

export function shippedSkillsRoot(): string {
  return path.join(packageRootFromSkillsCli(), 'skills', 'rho');
}

export async function packageVersionFromSkillsCli(): Promise<string> {
  const pkgPath = path.join(packageRootFromSkillsCli(), 'package.json');
  try {
    const parsed = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export async function discoverShippedSkills(): Promise<ShippedSkillCatalog> {
  const root = shippedSkillsRoot();
  const version = await packageVersionFromSkillsCli();
  const rootText = await fs.readFile(path.join(root, 'SKILL.md'), 'utf8');
  const rootMeta = parseFrontmatter(rootText);

  const refsDir = path.join(root, 'references');
  const refEntries = (await fs.readdir(refsDir, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isFile() && e.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const references: ShippedSkillReference[] = [];
  for (const entry of refEntries) {
    const stat = await fs.stat(path.join(refsDir, entry.name)).catch(() => null);
    references.push({
      name: entry.name.slice(0, -3),
      file: `references/${entry.name}`,
      bytes: stat?.size ?? 0,
    });
  }

  const opsDir = path.join(root, 'operations');
  const opEntries = (await fs.readdir(opsDir, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  const operations: ShippedOperationSkill[] = [];
  for (const entry of opEntries) {
    const skillPath = path.join(opsDir, entry.name, 'SKILL.md');
    const text = await fs.readFile(skillPath, 'utf8').catch(() => null);
    if (text === null) continue;
    const meta = parseFrontmatter(text);
    const id = entry.name.includes('-') ? entry.name.replace('-', '.') : entry.name;
    operations.push({
      id,
      dir: entry.name,
      name: meta.name ?? entry.name,
      description: meta.description ?? '',
      file: `operations/${entry.name}/SKILL.md`,
      bytes: Buffer.byteLength(text, 'utf8'),
    });
  }
  operations.sort((a, b) => {
    if (a.id === 'rho.work-graph') return -1;
    if (b.id === 'rho.work-graph') return 1;
    return a.id.localeCompare(b.id);
  });

  return {
    version,
    root,
    rootSkill: {
      id: 'rho',
      name: rootMeta.name ?? 'rho',
      description: rootMeta.description ?? '',
      file: 'SKILL.md',
      bytes: Buffer.byteLength(rootText, 'utf8'),
    },
    references,
    operations,
  };
}

export function isThinSkillStubText(text: string): boolean {
  return text.includes(THIN_SKILL_MODE_MARKER);
}

/**
 * Compact, anti-drift Agent-local Skill stub (strictly <= 2,500 UTF-8 bytes).
 * Keeps high-signal trigger metadata, 3 first-hop commands, iron safety rules,
 * and live zero-daemon `rho skills get` pointers so detailed docs never drift
 * across `~/.claude`, `~/.codex`, `~/.agents`, `~/.cursor`, `~/.config/opencode`,
 * or `~/.gemini/antigravity` after upgrades.
 */
export function renderThinRhoSkillStub(version: string): string {
  const stub = `---
name: rho
description: Use Rho (@rho-workspace/rho), the local shared browser workspace for files, figures, tables, live R/Python Notebooks, layered work graph, visual inspection and sticky notes. Use when opening/starting/stopping/upgrading Rho, connecting Claude Code/Codex/OpenCode/Harness, inspecting work state or figures, running R/Python in Rho, or troubleshooting Rho. 触发：打开/启动/连接/升级/诊断 Rho，查看工作图谱、视觉界面或便签，在 Rho 里做分析。
---
${THIN_SKILL_MODE_MARKER}
<!-- rho-skill-version: ${version} -->

# Rho (Anti-Drift Thin Skill Stub · v${version})

Rho is a local workspace in the browser for a person and their Agent on the same folder (no cloud account; your tools and permissions stay intact).

## First-hop commands

\`\`\`sh
rho open [FOLDER]                   # start Rho if needed, register folder, open browser
rho connect [FOLDER] --as NAME      # register project-scoped MCP tools for your client
rho graph digest [FOLDER]           # cold <=350-token work-graph & open-notes digest
\`\`\`

## Working inside a connected project

- **MCP tools**: start with \`rho_graph_read {}\` to orient; use \`rho_visual_read\` for live/rendered UI; use \`rho_kernel_run\` (when granted) or \`rho_call\` for R/Python & project actions; use \`rho_index\` / \`rho_resolve\` / \`rho_read\` only when you need an unfamiliar operation or a large result.
- **No MCP loaded yet**: run the same surface from shell via \`rho tool index|resolve|call|read|graph_read|visual_read|kernel_run|skills --as NAME\`, cold \`rho paths --project [FOLDER]\`, or \`rho visual tree|shot\`.
- **Boundaries**: reads are cold and never wake a service/kernel; never inspect \`.rho/\` directly; never invent missing inputs or citations; honour \`expectedVersion\` and \`handoffEpoch\` on sticky-note replies.

## Live version-matched docs (zero-daemon, <30 ms)

Do not rely on stale copies. Fetch exact docs for your installed Rho binary on demand (or via MCP \`skills/list\` & \`skills/get\`):

\`\`\`sh
rho skills list
rho skills get rho
rho skills get rho --reference <install|connect|tools|analysis|capture|screen-check|needs|troubleshooting>
rho skills get <rho.work-graph|rho.visual-lens|rho.analysis-run|rho.capture|rho.studio-layout|rho.clear-writing|rho.workspace|rho.person-files|rho.task-map|rho.screen-check>
\`\`\`
`;
  if (Buffer.byteLength(stub, 'utf8') > THIN_SKILL_STUB_MAX_BYTES) {
    throw new Error(`Thin Rho skill stub exceeded budget (${Buffer.byteLength(stub, 'utf8')} > ${THIN_SKILL_STUB_MAX_BYTES} bytes).`);
  }
  return stub;
}

export async function renderThinRhoSkillReferencesIndex(version: string): Promise<string> {
  const catalog = await discoverShippedSkills();
  const refLines = catalog.references.map(r => `- \`rho skills get rho --reference ${r.name}\` (${r.file}, ${r.bytes} B)`).join('\n');
  const opLines = catalog.operations.map(op => `- \`rho skills get ${op.id}\` (${op.file}, ${op.bytes} B)`).join('\n');
  return `${THIN_SKILL_MODE_MARKER}
<!-- rho-skill-version: ${version} -->

# Rho Live Skill References (v${version})

This folder uses Rho's anti-drift thin stub so your Agent always reads docs that match the installed \`rho\` binary without copying 18+ static markdown files on every upgrade.

## Reference topics (cold, zero-daemon)

${refLines}

## Operation Skills (also served over MCP \`skills/list\` & \`skills/get\`)

${opLines}

Need a self-contained offline copy instead? Re-install with \`rho --install-skill <dir> --full\` (or \`rho doctor --refresh-skills --full\`).
`;
}

export async function getShippedSkillContent(skillId: string, reference?: string): Promise<{
  id: string;
  reference?: string;
  version: string;
  file: string;
  bytes: number;
  digest: string;
  content: string;
}> {
  const catalog = await discoverShippedSkills();
  const rawId = skillId.trim();
  if (!rawId) throw Object.assign(new Error('Give a skill id such as `rho` or `rho.work-graph`.'), { exitCode: 2 });

  // Support shorthand `reference:<name>` or `references/<name>` when `--reference` is omitted.
  let normalizedId = rawId;
  let normalizedRef = reference?.trim();
  if (!normalizedRef && /^(?:reference:|references\/)/i.test(rawId)) {
    normalizedId = 'rho';
    normalizedRef = rawId.replace(/^(?:reference:|references\/)/i, '');
  }

  if (normalizedRef) {
    const cleanRef = normalizedRef.replace(/\.md$/i, '');
    if (!cleanRef || cleanRef.includes('/') || cleanRef.includes('\\') || cleanRef.includes('..')) {
      throw Object.assign(new Error(`Invalid reference topic ${JSON.stringify(normalizedRef)}.`), { exitCode: 2 });
    }
    if (normalizedId !== 'rho') {
      throw Object.assign(new Error(`Reference topics belong to the root \`rho\` skill. Run \`rho skills get rho --reference ${cleanRef}\`.`), { exitCode: 2 });
    }
    const found = catalog.references.find(r => r.name === cleanRef);
    if (!found) {
      throw Object.assign(new Error(`Unknown Rho reference topic ${JSON.stringify(cleanRef)}. Available: ${catalog.references.map(r => r.name).join(', ')}.`), { exitCode: 2 });
    }
    const content = await fs.readFile(path.join(catalog.root, found.file), 'utf8');
    return {
      id: 'rho',
      reference: found.name,
      version: catalog.version,
      file: found.file,
      bytes: Buffer.byteLength(content, 'utf8'),
      digest: 'sha256:' + sha256(content),
      content,
    };
  }

  if (normalizedId === 'rho') {
    const content = await fs.readFile(path.join(catalog.root, 'SKILL.md'), 'utf8');
    return {
      id: 'rho',
      version: catalog.version,
      file: 'SKILL.md',
      bytes: Buffer.byteLength(content, 'utf8'),
      digest: 'sha256:' + sha256(content),
      content,
    };
  }

  const foundOp = catalog.operations.find(op => op.id === normalizedId || op.dir === normalizedId || op.name === normalizedId);
  if (!foundOp) {
    const valid = ['rho', ...catalog.operations.map(op => op.id)].join(', ');
    throw Object.assign(new Error(`Unknown Rho skill ${JSON.stringify(normalizedId)}. Available: ${valid}.`), { exitCode: 2 });
  }
  const content = await fs.readFile(path.join(catalog.root, foundOp.file), 'utf8');
  return {
    id: foundOp.id,
    version: catalog.version,
    file: foundOp.file,
    bytes: Buffer.byteLength(content, 'utf8'),
    digest: 'sha256:' + sha256(content),
    content,
  };
}

export async function skillsCli(args: string[]): Promise<number> {
  const action = args[0];
  if (!action || action === '--help' || action === '-h' || action === 'help') {
    process.stdout.write(skillsUsage);
    return 0;
  }
  try {
    if (action === 'list') {
      const parsed = parseArgs({
        args: args.slice(1),
        options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
      });
      if (parsed.values.help) { process.stdout.write(skillsUsage); return 0; }
      const catalog = await discoverShippedSkills();
      if (parsed.values.json) {
        process.stdout.write(JSON.stringify({
          version: catalog.version,
          skills: [
            { id: catalog.rootSkill.id, name: catalog.rootSkill.name, file: catalog.rootSkill.file, bytes: catalog.rootSkill.bytes, references: catalog.references.map(r => r.name) },
            ...catalog.operations.map(op => ({ id: op.id, name: op.name, description: op.description, file: op.file, bytes: op.bytes })),
          ],
          references: catalog.references,
        }, null, 2) + '\n');
        return 0;
      }
      process.stdout.write(`Rho Skills (v${catalog.version}, cold local lookup):\n`);
      process.stdout.write(`  rho                 Root guide (${catalog.rootSkill.bytes} B)\n`);
      process.stdout.write(`  references:         ${catalog.references.map(r => r.name).join(', ')}\n`);
      process.stdout.write('Operation Skills:\n');
      for (const op of catalog.operations) {
        process.stdout.write(`  ${op.id.padEnd(20)} ${op.bytes} B\n`);
      }
      return 0;
    }
    if (action === 'get') {
      const parsed = parseArgs({
        args: args.slice(1),
        allowPositionals: true,
        options: {
          reference: { type: 'string' },
          ref: { type: 'string' },
          json: { type: 'boolean' },
          help: { type: 'boolean', short: 'h' },
        },
      });
      if (parsed.values.help) { process.stdout.write(skillsUsage); return 0; }
      const id = parsed.positionals[0];
      if (!id) {
        process.stderr.write('Usage: rho skills get <skill-id> [--reference <topic>] [--json]\n');
        return 2;
      }
      const result = await getShippedSkillContent(id, parsed.values.reference ?? parsed.values.ref);
      if (parsed.values.json) {
        process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      } else {
        process.stdout.write(result.content.endsWith('\n') ? result.content : result.content + '\n');
      }
      return 0;
    }
    process.stderr.write(`Unknown skills subcommand ${JSON.stringify(action)}.\n\n${skillsUsage}`);
    return 2;
  } catch (error) {
    const code = typeof (error as { exitCode?: unknown })?.exitCode === 'number' ? (error as { exitCode: number }).exitCode : 1;
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
    return code;
  }
}
