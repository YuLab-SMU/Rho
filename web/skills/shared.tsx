import { uiText } from '../i18n/messages.js';
import { type ReactNode, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { AnchoredPopover, easings } from '../ui/index.js';
import type { WorkspaceSnapshot } from '../../src/browser.js';
import { Icon } from '../icons.js';
import { size } from '../project.js';
import { type SkillList } from '../skills-work.js';
import { skillFileIcon, type SkillTreeNode } from '../skill-visuals.js';
import { readSkillMetadata } from '@rho-workspace/plugin-contracts/skill-file';

export type Summary = SkillList['skills'][number];
export type OperationSummary = NonNullable<WorkspaceSnapshot['catalog']['skills']>[number];

export function SkillDetail({ onBack, modes, actions, children }: {
  onBack: () => void;
  modes: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <motion.article
      className="skills-detail sw-detail-shell"
      aria-labelledby="skill-title"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: easings.outExpo }}
    >
      <div className="sw-detail-bar">
        <button type="button" className="sw-back-btn" onClick={onBack}>
          <Icon name="back" size={15} />
          <span>{uiText("Back")}</span>
        </button>
        {modes}
        <div className="sw-detail-actions">{actions}</div>
      </div>
      {children}
    </motion.article>
  );
}

export function SkillActionsMenu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="icon-button"
        aria-label={uiText("More skill actions")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <Icon name="more-horizontal" size={15} />
      </button>
      <AnchoredPopover
        open={open}
        anchor={anchor.current}
        placement="bottom-end"
        sideOffset={6}
        onClose={() => setOpen(false)}
        onClick={event => {
          if (event.target instanceof Element && event.target.closest('[role="menuitem"]')) setOpen(false);
        }}
        className="sw-filter-pop"
        role="menu"
        label={label}
      >
        {children}
      </AnchoredPopover>
    </>
  );
}

export function SkillFileTree({
  nodes,
  activePath,
  onSelect,
  depth = 0,
  compactDefault = false,
}: {
  nodes: readonly SkillTreeNode[];
  activePath: string;
  onSelect: (path: string) => void;
  depth?: number;
  compactDefault?: boolean;
}) {
  const [toggledDirs, setToggledDirs] = useState<Record<string, boolean>>({});
  const secondaryDirs = /^(?:dist|build|out|output|evals)$/i;
  return (
    <ul className="sw-tree-list">
      {nodes.map(node => {
        if (node.kind === 'dir') {
          const containsActive = activePath.startsWith(node.path + '/');
          const defaultOpen = containsActive || (!secondaryDirs.test(node.name) && (!compactDefault || depth === 0));
          const isOpen = toggledDirs[node.path] ?? defaultOpen;
          return (
            <li key={node.path}>
              <button
                type="button"
                className="sw-tree-row"
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                aria-expanded={isOpen}
                onClick={() => setToggledDirs(prev => ({ ...prev, [node.path]: !isOpen }))}
              >
                <span className={'sw-tree-chevron' + (isOpen ? ' open' : '')} aria-hidden="true">
                  <Icon name="chevron" size={11} />
                </span>
                <Icon name="folder" size={13} />
                <span className="sw-tree-label">{node.name}</span>
              </button>
              {isOpen && <SkillFileTree nodes={node.children} activePath={activePath} onSelect={onSelect} depth={depth + 1} compactDefault={compactDefault} />}
            </li>
          );
        }
        return (
          <li key={node.path}>
            <button
              type="button"
              className={'sw-tree-row' + (node.path === activePath ? ' active' : '')}
              style={{ paddingLeft: `${18 + depth * 14}px` }}
              title={`${node.path} · ${size(node.bytes)}`}
              onClick={() => onSelect(node.path)}
            >
              <Icon name={skillFileIcon(node.fileKind, node.path)} size={13} />
              <span className="sw-tree-label">{node.name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// Honest provenance/review badge for project conventions in `.claude/skills/`.
export function skillStatus(outside: boolean, last: { kind: string; by: string; undoneBy?: string | null; evidence?: readonly unknown[] } | null): { label: string; shortLabel: string; tone: 'outside' | 'agent' | 'person' | 'neutral' } | null {
  if (outside || !last) return { label: uiText("Unreviewed outside edit"), shortLabel: uiText("Outside edit"), tone: 'outside' };
  if (last.kind === 'removed' || last.undoneBy) return null;
  if (last.kind === 'outside') return { label: uiText("Unreviewed outside edit"), shortLabel: uiText("Outside edit"), tone: 'outside' };
  if (last.kind === 'reviewed' && last.by === 'browser:local') return { label: uiText("Reviewed by you"), shortLabel: uiText("Reviewed"), tone: 'person' };
  if (last.by === 'browser:local') return { label: uiText("Recorded by you"), shortLabel: uiText("Yours"), tone: 'person' };
  return { label: uiText("Agent-proposed · active"), shortLabel: uiText("Agent · active"), tone: 'agent' };
}

export const Twisty = () => <span className="skills-twisty" aria-hidden="true"><Icon name="chevron" size={11} stroke={2} /></span>;
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const withoutTitle = (body: string, name: string) => body.replace(/^\s*# (.+)\n+/, (line, title: string) => words(title) === words(name) ? '' : line);
export const withoutFrontmatter = (text: string, name: string) => withoutTitle(readSkillMetadata(text).body, name);
