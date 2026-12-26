import type { CSSProperties } from 'react';
import type { IconName } from './icons.js';

/**
 * Clean, sculptural skill badge:
 * 1. Renders the skill's own bundled artwork (`assets/icon.svg` / `icon_small`) when present.
 * 2. Otherwise renders a quiet neutral squircle with a precision-faceted isometric Skill Cube
 *    (harmonious iridescent pearl-indigo for Installed, crisp sapphire for Project, brushed
 *    silver-slate for Built-in, or tinted cleanly from `agents/openai.yaml` `brand_color`).
 */
export function SkillIconBadge({
  name,
  layer = 'installed',
  size = 'md',
  iconDataUrl,
  brandColor,
}: {
  name: string;
  description?: string;
  layer?: 'installed' | 'project' | 'builtin';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  iconDataUrl?: string;
  brandColor?: string;
}) {
  if (iconDataUrl) {
    return (
      <span className={`sw-icon has-art size-${size}`} aria-hidden="true">
        <img className="sw-icon-img" src={iconDataUrl} alt="" loading="lazy" decoding="async" />
      </span>
    );
  }

  const glyphSize = size === 'lg' ? 26 : size === 'md' ? 19 : size === 'sm' ? 15 : 13;
  const brandStyle = brandColor
    ? ({ '--sw-brand': brandColor } as CSSProperties)
    : undefined;

  return (
    <span
      className={`sw-icon size-${size} layer-${layer}${brandColor ? ' has-brand' : ''}`}
      style={brandStyle}
      data-skill={name}
      aria-hidden="true"
    >
      <SkillPrismGlyph size={glyphSize} />
    </span>
  );
}

/** Precision 3-face rounded isometric skill cube (zero duplicate SVG gradient IDs). */
function SkillPrismGlyph({ size }: { size: number }) {
  return (
    <svg className="sw-prism" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      {/* Top diamond facet */}
      <path
        className="sw-prism-top"
        d="M12 3.1 19.6 7.5 12 11.9 4.4 7.5Z"
      />
      {/* Left facet */}
      <path
        className="sw-prism-left"
        d="M4.4 7.5 12 11.9V20.8L4.4 16.4Z"
      />
      {/* Right facet */}
      <path
        className="sw-prism-right"
        d="M19.6 7.5 12 11.9V20.8L19.6 16.4Z"
      />
      {/* Crisp outer silhouette + luminous inner ridge */}
      <path
        className="sw-prism-edge"
        d="M12 3.1 19.6 7.5v8.9L12 20.8l-7.6-4.4V7.5Z"
        strokeWidth="1.05"
        strokeLinejoin="round"
      />
      <path
        className="sw-prism-ridge"
        d="M4.6 7.6 12 11.9l7.4-4.3M12 11.9v8.6"
        strokeWidth="0.85"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface SkillFileEntry {
  path: string;
  bytes: number;
  kind: 'markdown' | 'code' | 'image' | 'text' | 'other';
}

export type SkillTreeNode =
  | { kind: 'dir'; name: string; path: string; children: SkillTreeNode[] }
  | { kind: 'file'; name: string; path: string; bytes: number; fileKind: SkillFileEntry['kind'] };

/** Convert flat relative skill paths into a sorted nested file tree (`SKILL.md` pinned first). */
export function buildSkillTree(files: readonly SkillFileEntry[]): SkillTreeNode[] {
  const root: SkillTreeNode[] = [];
  const dirMap = new Map<string, Extract<SkillTreeNode, { kind: 'dir' }>>();

  const ensureDir = (dirPath: string): Extract<SkillTreeNode, { kind: 'dir' }> => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split('/');
    const name = parts.at(-1)!;
    const node: Extract<SkillTreeNode, { kind: 'dir' }> = { kind: 'dir', name, path: dirPath, children: [] };
    dirMap.set(dirPath, node);
    if (parts.length === 1) {
      root.push(node);
    } else {
      ensureDir(parts.slice(0, -1).join('/')).children.push(node);
    }
    return node;
  };

  for (const file of files) {
    const parts = file.path.split('/');
    const name = parts.at(-1)!;
    const leaf: SkillTreeNode = { kind: 'file', name, path: file.path, bytes: file.bytes, fileKind: file.kind };
    if (parts.length === 1) {
      root.push(leaf);
    } else {
      ensureDir(parts.slice(0, -1).join('/')).children.push(leaf);
    }
  }

  const secondaryDir = /^(?:dist|build|out|output|evals|coverage|tmp)$/i;
  const sortNodes = (nodes: SkillTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind === 'file' && a.path === 'SKILL.md') return -1;
      if (b.kind === 'file' && b.path === 'SKILL.md') return 1;
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      if (a.kind === 'dir' && b.kind === 'dir') {
        const as = secondaryDir.test(a.name) ? 1 : 0;
        const bs = secondaryDir.test(b.name) ? 1 : 0;
        if (as !== bs) return as - bs;
      }
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) if (n.kind === 'dir') sortNodes(n.children);
  };
  sortNodes(root);
  return root;
}

export function skillFileIcon(kind: SkillFileEntry['kind'], path: string): IconName {
  if (path === 'SKILL.md') return 'document';
  if (kind === 'image') return 'image';
  if (kind === 'markdown') return 'document';
  if (kind === 'code') return 'code';
  return 'file';
}

/** Generate 2–3 grounded starter prompt chips from author default_prompt & real SKILL.md headings. */
export function buildStarterPrompts(name: string, _description: string, body?: string | null, defaultPrompt?: string): string[] {
  const prompts: string[] = [];
  if (defaultPrompt) {
    // Strip redundant leading `$skill-name` or `Use $skill-name to` since the pill already leads with the skill badge.
    const cleaned = defaultPrompt
      .replace(new RegExp(`^(?:use\\s+|请用\\s*)?[/$]${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s+to|\\s*来|\\s+)?`, 'i'), '')
      .trim();
    if (cleaned) prompts.push(cleaned.charAt(0).toUpperCase() + cleaned.slice(1));
  }
  const headings: string[] = [];
  if (body) {
    const clean = body.replace(/^---[\s\S]*?\n---\n?/, '');
    for (const m of clean.matchAll(/^#{2,3}\s+([^\n#]{4,64})$/gm)) {
      const h = m[1]!.replace(/[`*_[\]()]/g, '').replace(/^\d+[.)]\s*/, '').trim();
      if (!h || /^(?:rules|notes|references|when to use|overview|summary|boundaries|limits|install|usage)$/i.test(h)) continue;
      if (!headings.includes(h)) headings.push(h);
      if (headings.length >= 2) break;
    }
  }
  if (prompts.length === 0) {
    prompts.push('Help me get started with this skill in this project');
  }
  if (headings[0] && prompts.length < 3) prompts.push(`Walk through “${headings[0]}” on my current files`);
  if (headings[1] && prompts.length < 3) prompts.push(`Apply “${headings[1]}” to the current task`);
  if (prompts.length < 2) prompts.push('Show how this skill applies to the current project');
  return prompts.slice(0, 3);
}

/** Extract frontmatter description and clean body for editing or previewing SKILL.md. */
export function splitSkillMarkdown(raw: string): { frontmatter: string | null; body: string } {
  const normalized = raw.replace(/^\uFEFF/, '');
  const fm = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!fm) return { frontmatter: null, body: normalized };
  return { frontmatter: fm[1]!, body: normalized.slice(fm[0].length).replace(/^\r?\n/, '') };
}

export function downloadSkillMarkdown(name: string, content: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.replace(/[^a-zA-Z0-9._-]+/g, '-')}-SKILL.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
