import type { Block } from './agent-markdown.js';
import { isIgnoredProjectPath } from './project-ignore.js';
import type { StudioFile } from './studio-layout.js';
import { projectPath, type PathScope } from './work-graph.js';

// The statement refers to the file at the time of that message. Even at
// Now, a later write to the same path must not replace its illustration.
export function answerFile(target: string, project: PathScope, files: StudioFile[], at: number) {
  if (/[\u0000-\u001f]|^[/\\]{2}/.test(target) || (/^[a-z][\w+.-]*:/i.test(target) && !/^[a-z]:[/\\]/i.test(target))) return;
  let decoded: string;
  try { decoded = decodeURIComponent(target); } catch { return; }
  const path = projectPath(decoded, project);
  if (!path || isIgnoredProjectPath(path) || path.split('/').some(part => part.startsWith('.'))) return;
  const version = files.find(file => file.path === path)?.versions.findLast(v => v.at <= at);
  return { path, version };
}

// Let a leading illustration share a row with the section that follows
// it. Keep source order, including captions and links. A document without
// that structure stays a single column.
export function answerSections(blocks: Block[]) {
  const heading = blocks.findIndex(b => b.type === 'heading');
  const image = blocks[heading + 1];
  if (heading < 0 || image?.type !== 'paragraph' || image.children.length !== 1 ||
      image.children[0]?.type !== 'file' || !image.children[0].image) return;
  const next = blocks.findIndex((b, i) => i > heading && b.type === 'heading');
  if (next < 0 || blocks[next + 1]?.type !== 'paragraph') return;
  const end = blocks.findIndex((b, i) => i > next && b.type === 'heading');
  let split = end < 0 ? blocks.length : end;
  // A short list immediately after the paragraph can sit alongside the
  // figure too. Leave longer sections at the full reading width.
  const list = blocks[split + 1];
  if (split === next + 2 && list?.type === 'list' && list.items.length <= 4 &&
      (!blocks[split + 2] || blocks[split + 2].type === 'heading')) split += 2;
  return { lead: blocks.slice(0, heading), figure: blocks.slice(heading, next),
    body: blocks.slice(next, split), rest: blocks.slice(split) };
}

// Adjacent attachment-only lines can wrap as one row. Keep separators in
// normal prose, where they may be part of what the author said.
export function answerBlocks(blocks: Block[]) {
  const result: Block[] = [];
  let row: Extract<Block, { type: 'paragraph' }> | undefined;
  for (const block of blocks) {
    if (block.type === 'paragraph' && block.children.some(n => n.type === 'file') &&
        block.children.every(n => n.type === 'file' ? !n.image : n.type === 'break' || (n.type === 'text' && /^[ ·|]*$/.test(n.text)))) {
      if (!row) { row = { type: 'paragraph', children: [] }; result.push(row); }
      row.children.push(...block.children.filter(n => n.type === 'file'));
    } else { row = undefined; result.push(block); }
  }
  return result;
}
