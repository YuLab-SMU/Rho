#!/usr/bin/env node
// Assemble the public documentation site from docs/ and check its coverage.
//
// docs/ stays the single source of truth, including the guide in docs/README.md.
// This script discovers Markdown files in docs/, code-guide/ and records/, copies
// each page into site/content/<section>/, rewrites relative links using real file
// resolution, records the exact source of every published page, and fails when a
// document is neither published nor explicitly withheld.
//
//   node scripts/site/docs-site.mjs            assemble site/content
//   node scripts/site/docs-site.mjs --check    verify coverage without writing
//
// site/.vitepress/generated/links.json maps source links to published targets.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const docsDir = join(repo, 'docs');
const contentDir = join(repo, 'site', 'content');
const docsAssetsDir = join(docsDir, 'assets');
const publicAssetsDir = join(contentDir, 'docs-assets');
const navFile = join(repo, 'site', '.vitepress', 'generated', 'navigation.json');
const linkFile = join(repo, 'site', '.vitepress', 'generated', 'links.json');
const blobBase = 'https://github.com/YuLab-SMU/Rho/blob/main';
// An image is fetched from the file itself: a blob URL answers with GitHub's page, not the image.
const rawBase = 'https://raw.githubusercontent.com/YuLab-SMU/Rho/main';

// Section of every published document. A document appears once: the section is
// where a reader should meet it first, not every place it is relevant.
const SECTIONS = {
  concepts: [
    'ARCHITECTURE',
    'COLLABORATION',
    'EXECUTION',
    'TECHSTACK',
    'DEVELOPMENT',
    'ROADMAP',
    'AGENT-ACTIVITY',
    'CODE-GUIDE',
    'CODE-ARCHITECTURE',
  ],
  reference: [
    'GUIDE',
    'STATUS',
    'HEADLESS',
    'FRONTEND',
    'TUTORIAL',
    'RELEASE',
    'PLUGIN-AUTHORING',
    'THIRD-PARTY-PLUGINS',
    'DEEPSEEK-HARNESS',
    'SKILLS-MAP',
    'CODE-PLUGIN-CONNECTIONS',
    'CODE-AGENT-PERSON',
    'CODE-PLUGIN-AUTHORING',
  ],
};

// reports/ holds standalone multi-part technical reports linked on GitHub.
const WITHHELD_DIRS = new Set(['assets', 'reports']);

const SECTION_TITLES = {
  concepts: 'Concepts',
  reference: 'Reference',
  records: 'Records',
};

const SECTION_INTROS = {
  concepts:
    'Who owns what, how work advances, and which guarantees hold. These pages describe Rho as it is implemented.',
  reference:
    'Start with the guide to find a task, or check Status for current behavior and open questions.',
  records:
    'Selected milestone episodes and acceptance records kept with their observations, failures and limits. Earlier per-iteration records remain in Git history.',
};

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const toPosix = (p) => p.split('\\').join('/');

// GitHub anchors that differ from VitePress IDs, translated only in site copies.
const SITE_ANCHORS = {
  'records/AGENT-EVIDENCE-REVIEW.md': { 'finding-an-editors-comment': 'finding-an-editor-s-comment' },
  'RELEASE.md': { 'version-0512-publication': 'version-0-5-12-publication' },
  'records/FOUNDATION-COSTS.md': {
    'preparing-rho-0538': 'preparing-rho-0-5-38',
    'checking-the-0537-packages': 'checking-the-0-5-37-packages',
    'core-0536-on-npm': 'core-0-5-36-on-npm',
    'core-packages-from-0535': 'core-packages-from-0-5-35',
    'sqlite-projects-in-0534': 'sqlite-projects-in-0-5-34',
  },
};

function walk(dir, out = []) {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (WITHHELD_DIRS.has(entry)) continue;
      walk(full, out);
    } else if (entry.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

function sectionOf(relPath, name) {
  for (const [section, names] of Object.entries(SECTIONS)) {
    if (names.includes(name)) return section;
  }
  if (relPath.startsWith('records/') || /-EPISODE$/.test(name) || /-ACCEPTANCE$/.test(name)) {
    return 'records';
  }
  return null;
}

function titleOf(markdown, fallback) {
  const match = /^#\s+(.+)$/m.exec(markdown);
  if (!match) return fallback;
  return match[1].replace(/`/g, '').trim();
}

// Skip headings and date-only setup lines to find the first piece of prose.
function summaryOf(markdown) {
  const body = markdown.replace(/^#[^\n]*\n+/, '');
  const paragraphs = body.split(/\n\s*\n/);
  for (const paragraph of paragraphs) {
    if (/^\d{4}-\d{2}-\d{2}\s+·/.test(paragraph)) continue;
    const text = paragraph
      .split('\n')
      .filter((line) => !/^\s*(?:\||```|#{1,6}\s)/.test(line))
      .join(' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[`*_]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^(?:Updated:?\s+)?\d{4}-\d{2}-\d{2}\.?\s+/, '')
      .trim();
    if (text.length < 40 || /^Updated:?\s/.test(text)) continue;
    const sentence = /^(.{40,200}?[.!?])\s/.exec(text);
    const candidate = sentence ? sentence[1] : text;
    return candidate.length > 170 ? `${candidate.slice(0, 167).trimEnd()}…` : candidate;
  }
  return '';
}

function updatedOf(markdown) {
  const match = /^Updated:?\s*(\d{4}-\d{2}-\d{2})/m.exec(markdown) ?? /(\d{4}-\d{2}-\d{2})/.exec(markdown.slice(0, 600));
  return match ? match[1] : null;
}

const files = walk(docsDir);
const published = new Map(); // name -> {file, relPath, section, url, title}
const publishedByFile = new Map(); // absolute file path -> entry
const problems = [];

for (const file of files) {
  const relPath = toPosix(relative(docsDir, file));
  const name = relPath === 'README.md' ? 'GUIDE' : relPath.replace(/\.md$/, '').split('/').pop();
  const section = sectionOf(relPath, name);
  if (!section) {
    problems.push(`${toPosix(relative(repo, file))}: no section. Add it to SECTIONS or records/.`);
    continue;
  }
  if (published.has(name)) {
    problems.push(`${toPosix(relative(repo, file))}: duplicate page slug "${name}" (already used by ${published.get(name).relPath}).`);
    continue;
  }
  const markdown = readFileSync(file, 'utf8');
  const entry = {
    file,
    relPath,
    section,
    url: `/${section}/${slug(name)}`,
    title: titleOf(markdown, name),
  };
  published.set(name, entry);
  publishedByFile.set(file, entry);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

// Link targets that resolve to a published doc become site routes; images in
// docs/assets/ become local /docs-assets/ paths; everything else resolves on GitHub.
const rewritten = [];
const usedAssets = new Set();

function rewriteLinks(markdown, name, sourceFile) {
  const sourceDir = dirname(sourceFile);
  return markdown.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g, (whole, bang, text, target, title) => {
    if (/^(https?:|mailto:|#)/.test(target)) return whole;
    const [rawTarget, anchor] = target.split('#');
    if (!rawTarget) return whole;
    const resolved = resolve(sourceDir, rawTarget);
    if (!existsSync(resolved)) {
      problems.push(`${toPosix(relative(repo, sourceFile))}: missing local target "${target}".`);
    }
    if (resolved === join(docsDir, 'records')) {
      rewritten.push({ from: name, target, url: '/records/' });
      return `[${text}](/records/)`;
    }
    const assetRel = toPosix(relative(docsAssetsDir, resolved));
    if (bang && !assetRel.startsWith('..')) {
      usedAssets.add(assetRel);
      const url = `/docs-assets/${assetRel}${anchor ? `#${anchor}` : ''}`;
      rewritten.push({ from: name, target, url });
      return `${bang}[${text}](${url}${title ?? ''})`;
    }
    const hit = publishedByFile.get(resolved);
    if (hit) {
      const siteAnchor = SITE_ANCHORS[hit.relPath]?.[anchor] ?? anchor;
      const url = `${hit.url}${siteAnchor ? `#${siteAnchor}` : ''}`;
      rewritten.push({ from: name, target, url });
      return `${bang}[${text}](${url}${title ?? ''})`;
    }
    const repoRel = toPosix(relative(repo, resolved));
    const url = bang ? `${rawBase}/${repoRel}` : `${blobBase}/${repoRel}${anchor ? `#${anchor}` : ''}`;
    rewritten.push({ from: name, target, url });
    return `${bang}[${text}](${url}${title ?? ''})`;
  });
}

const navigation = Object.fromEntries(Object.keys(SECTION_TITLES).map((key) => [key, []]));
const assembled = [];

for (const [name, entry] of published) {
  const markdown = readFileSync(entry.file, 'utf8');
  const body = rewriteLinks(markdown, name, entry.file);
  const banner =
    entry.section === 'records'
      ? `::: warning Historical record\nThis page records what happened on a date, with its observed failures and limits. It is not a requirement for the current implementation. Current behaviour is in [Status](/reference/status).\n:::\n\n`
      : '';
  const out = join(contentDir, entry.section, `${slug(name)}.md`);
  const content = `${banner}${body}`;
  assembled.push({ out, content, entry, name });
  navigation[entry.section].push({
    text: entry.title,
    link: entry.url,
    summary: summaryOf(markdown),
    source: toPosix(relative(repo, entry.file)),
    updated: updatedOf(markdown),
  });
}

// Section indexes are generated so they cannot drift from what is published.
const generated = [];
for (const [section, items] of Object.entries(navigation)) {
  const sorted = items.sort((a, b) => {
    if (section === 'records') {
      const left = a.updated ?? '';
      const right = b.updated ?? '';
      if (left !== right) return right.localeCompare(left);
      return a.text.localeCompare(b.text);
    }
    if (section === 'reference') {
      const rank = (x) => x.link.endsWith('/guide') ? 0 : x.link.endsWith('/status') ? 1 : 2;
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
    }
    return a.text.localeCompare(b.text);
  });
  navigation[section] = sorted;
  const lines = [
    `# ${SECTION_TITLES[section]}`,
    '',
    SECTION_INTROS[section],
    '',
    ...sorted.map(
      (item) =>
        `- ${item.updated ? `\`${item.updated}\` ` : ''}[${item.text}](${item.link}) — ${item.summary || 'Record.'}`,
    ),
    '',
  ];
  generated.push({ out: join(contentDir, section, 'index.md'), content: lines.join('\n') });
}

const linksReport = {
  generated_at: new Date().toISOString(),
  documents: assembled
    .map(({ entry }) => ({
      source: toPosix(relative(repo, entry.file)),
      page: entry.url,
      section: entry.section,
    }))
    .sort((a, b) => a.page.localeCompare(b.page)),
  rewritten_links: rewritten.sort((a, b) => a.from.localeCompare(b.from) || a.target.localeCompare(b.target)),
};

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

const withheld = [...WITHHELD_DIRS].filter((dir) => existsSync(join(docsDir, dir))).map((dir) => `${dir}/`);

const MAX_UNREFERENCED_ASSET_BYTES = 500 * 1024;

function findLargeUnreferencedAssets() {
  if (!existsSync(docsAssetsDir)) return [];
  const large = [];
  const walkAssets = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      if (entry === '.DS_Store') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walkAssets(full);
      else if (st.size > MAX_UNREFERENCED_ASSET_BYTES) {
        const rel = toPosix(relative(docsAssetsDir, full));
        if (!usedAssets.has(rel)) large.push({ rel, name: entry, bytes: st.size });
      }
    }
  };
  walkAssets(docsAssetsDir);
  if (!large.length) return [];
  const corpus = [];
  const collectText = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) collectText(full);
      else if (/\.(md|mjs|js|ts|tsx|json|html|vue)$/.test(entry)) corpus.push(readFileSync(full, 'utf8'));
    }
  };
  for (const rootFile of ['README.md', 'SETUP.md']) {
    const p = join(repo, rootFile);
    if (existsSync(p)) corpus.push(readFileSync(p, 'utf8'));
  }
  collectText(docsDir);
  collectText(join(repo, 'skills'));
  collectText(join(repo, 'scripts'));
  const combined = corpus.join('\n');
  return large.filter(item => !combined.includes(item.name));
}

if (process.argv.includes('--check')) {
  // The development guide lists local npm checks. Historical records can
  // legitimately refer to commands that no longer exist in this checkout.
  const { scripts } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const development = readFileSync(join(docsDir, 'DEVELOPMENT.md'), 'utf8');
  const commands = development.matchAll(/`(npm run [\w:.-]+|acceptance:[\w:.-]+)`/g);
  for (const [, example] of commands) {
    const command = example.replace(/^npm run /, '');
    if (!Object.hasOwn(scripts, command)) {
      problems.push(`docs/DEVELOPMENT.md: npm run ${command} is missing from package.json.`);
    }
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  const existing = existsSync(navFile) ? JSON.parse(readFileSync(navFile, 'utf8')) : null;
  if (!existing) {
    console.error('No generated navigation. Run `npm run docs:assemble` first.');
    process.exit(1);
  }
  const count = Object.values(existing.sections ?? {}).reduce((sum, list) => sum + list.length, 0);
  if (count !== published.size) {
    console.error(`Generated navigation covers ${count} pages, docs/ publishes ${published.size}.`);
    process.exit(1);
  }
  const orphans = findLargeUnreferencedAssets();
  if (orphans.length) {
    for (const item of orphans) {
      console.error(`docs/assets/${item.rel} (${(item.bytes / 1024).toFixed(0)} KiB) exceeds 500 KiB and has no references in docs/, skills/, scripts/ or README.md.`);
    }
    process.exit(1);
  }
  console.log(`docs-site: ${published.size} documents covered, ${rewritten.length} links rewritten.`);
  process.exit(0);
}

mkdirSync(contentDir, { recursive: true });
for (const section of Object.keys(SECTION_TITLES)) {
  rmSync(join(contentDir, section), { recursive: true, force: true });
  mkdirSync(join(contentDir, section), { recursive: true });
}
rmSync(publicAssetsDir, { recursive: true, force: true });
for (const assetRel of [...usedAssets].sort()) {
  const src = join(docsAssetsDir, assetRel);
  if (!existsSync(src)) continue;
  const dest = join(publicAssetsDir, assetRel);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
}
mkdirSync(dirname(navFile), { recursive: true });

for (const { out, content } of [...assembled, ...generated]) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, content);
}
writeFileSync(
  navFile,
  `${JSON.stringify(
    {
      sections: navigation,
      withheld,
      titles: SECTION_TITLES,
      intros: SECTION_INTROS,
      documents: linksReport.documents.length,
    },
    null,
    2,
  )}\n`,
);
writeFileSync(linkFile, `${JSON.stringify(linksReport, null, 2)}\n`);

console.log(
  `docs-site: published ${published.size} documents in ${Object.keys(SECTION_TITLES).length} sections, ` +
    `rewrote ${rewritten.length} links, withheld ${withheld.length} entries.`,
);
