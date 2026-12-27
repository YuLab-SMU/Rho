import { uiText } from './i18n/messages.js';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { ProjectSummary } from '../src/browser.js';
import { projectName } from './home.js';
import { Icon } from './icons.js';
import { AnchoredPopover } from './ui/index.js';
import './project-avatar.css';

export type ProjectAvatarColor =
  | 'neutral'
  | 'coral'
  | 'orange'
  | 'amber'
  | 'emerald'
  | 'sky'
  | 'iris'
  | 'rose';

export interface ProjectAvatarConfig {
  color?: ProjectAvatarColor;
  /** Vector icon id from PROJECT_AVATAR_ICONS, or 'initials' to show a refined monogram. */
  icon?: string;
  /** Optional custom emoji or 1–2 character glyph overriding icon. */
  glyph?: string;
  /** Compressed 128x128 square data URL (image/webp, image/png, or image/jpeg) for an uploaded avatar. */
  image?: string;
}

export interface ProjectAvatarColorDef {
  id: ProjectAvatarColor;
  label: string;
}

export const PROJECT_AVATAR_COLORS: readonly ProjectAvatarColorDef[] = [
  { id: 'neutral', label: 'Neutral' },
  { id: 'coral', label: 'Coral' },
  { id: 'orange', label: 'Orange' },
  { id: 'amber', label: 'Amber' },
  { id: 'emerald', label: 'Emerald' },
  { id: 'sky', label: 'Sky' },
  { id: 'iris', label: 'Iris' },
  { id: 'rose', label: 'Rose' },
];

export type ProjectAvatarCategory = 'all' | 'science' | 'business' | 'dev';

export interface ProjectAvatarIconDef {
  id: string;
  label: string;
  category: Exclude<ProjectAvatarCategory, 'all'>;
  keywords: string;
  path: string;
}

export const PROJECT_AVATAR_ICONS: readonly ProjectAvatarIconDef[] = [
  // General & Development
  { id: 'folder', label: 'Folder', category: 'dev', keywords: 'folder directory project general workspace', path: 'M3.5 7.5a2 2 0 0 1 2-2h3.7a1.8 1.8 0 0 1 1.35.6l1.1 1.25c.34.38.82.6 1.33.6H18.5a2 2 0 0 1 2 2v6.55a2.2 2.2 0 0 1-2.2 2.2H5.7a2.2 2.2 0 0 1-2.2-2.2z' },
  { id: 'code', label: 'Code', category: 'dev', keywords: 'code script programming software dev engineering', path: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5.5 10.5 18.5' },
  { id: 'braces', label: 'Braces', category: 'dev', keywords: 'braces json notebook python r script function', path: 'M8.5 4.5c-2 0-2.5 1-2.5 2.75v2C6 10.5 5.25 11.5 3.5 12c1.75.5 2.5 1.5 2.5 2.75v2c0 1.75.5 2.75 2.5 2.75M15.5 4.5c2 0 2.5 1 2.5 2.75v2c0 1.25.75 2.25 2.5 2.75-1.75.5-2.5 1.5-2.5 2.75v2c0 1.75-.5 2.75-2.5 2.75' },
  { id: 'terminal', label: 'Terminal', category: 'dev', keywords: 'terminal shell console cli bash command demo', path: 'M4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM7.5 9.5 10.5 12l-3 2.5M12.5 14.5h4' },
  { id: 'database', label: 'Database', category: 'dev', keywords: 'database sql table dataset warehouse storage csv', path: 'M12 4.5c4.4 0 7.5 1.2 7.5 2.8S16.4 10 12 10 4.5 8.8 4.5 7.3 7.6 4.5 12 4.5zM4.5 7.3v9.4c0 1.6 3.1 2.8 7.5 2.8s7.5-1.2 7.5-2.8V7.3M4.5 12c0 1.6 3.1 2.8 7.5 2.8s7.5-1.2 7.5-2.8' },
  { id: 'server', label: 'Cluster / GPU', category: 'dev', keywords: 'server cluster gpu remote compute hpc slurm cloud', path: 'M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v3A1.5 1.5 0 0 1 19 10.5H5A1.5 1.5 0 0 1 3.5 9V6A1.5 1.5 0 0 1 5 4.5zM5 13.5h14a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18v-3A1.5 1.5 0 0 1 5 13.5zM7.5 7.5h.01M7.5 16.5h.01' },
  { id: 'layers', label: 'Layers', category: 'dev', keywords: 'layers pipeline stack architecture system', path: 'M12 3 3 8l9 5 9-5-9-5zM3 13l9 5 9-5M3 17.5l9 5 9-5' },
  { id: 'workflow', label: 'Workflow', category: 'dev', keywords: 'workflow graph automation dag flow pipeline', path: 'M4 4.5h6v5H4zM14 14.5h6v5h-6zM7 9.5V13a2.5 2.5 0 0 0 2.5 2.5H14' },
  { id: 'spark', label: 'Spark / Agent', category: 'dev', keywords: 'spark agent assistant idea magic ai', path: 'M12 3v5M12 16v5M3 12h5M16 12h5M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z' },
  { id: 'tool', label: 'Tools', category: 'dev', keywords: 'tool wrench engineering build utility infra', path: 'M14.7 6.3a4 4 0 0 0-5.1 5.1L4 17l3 3 5.6-5.6a4 4 0 0 0 5.1-5.1l-2.6 2.6-2.4-.6-.6-2.4z' },
  { id: 'palette', label: 'Design', category: 'dev', keywords: 'palette design ui ux art color visual theme', path: 'M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H13a1.5 1.5 0 0 1 0-3h3.5A4.5 4.5 0 0 0 21 8.5C21 5.46 16.97 3 12 3zM7.5 10.5h.01M10.5 7.5h.01M14.5 7.5h.01' },

  // Science, Research & Bioinformatics
  { id: 'flask', label: 'Lab flask', category: 'science', keywords: 'flask lab chemistry analysis experiment science research assay', path: 'M9 3h6M10 3v5.2L5.2 17a2 2 0 0 0 1.75 3h10.1a2 2 0 0 0 1.75-3L14 8.2V3M7.5 14.5h9' },
  { id: 'dna', label: 'DNA helix', category: 'science', keywords: 'dna bio biology genomics rna genetics sequence omics scrna', path: 'M7 3c0 4.5 10 4.5 10 9s-10 4.5-10 9M17 3c0 4.5-10 4.5-10 9s10 4.5 10 9M8.5 6.5h7M8.5 17.5h7M10 12h4' },
  { id: 'microscope', label: 'Microscope', category: 'science', keywords: 'microscope cell pathology imaging lab biology science', path: 'M6 19.5h12M9 19.5v-3.5M12 4v3M10 7h4l1 6h-6l1-6zM12 13v2a4 4 0 0 0 4 4M8.5 16h5' },
  { id: 'atom', label: 'Atom / Physics', category: 'science', keywords: 'atom physics quantum nuclear particle chemistry science energy', path: 'M12 12h.01M12 3.5c2.6 0 4.7 3.8 4.7 8.5s-2.1 8.5-4.7 8.5-4.7-3.8-4.7-8.5 2.1-8.5 4.7-8.5zM4.6 7.8c1.3-2.2 5.7-2.2 9.8.2 4.1 2.4 6.3 6.1 5 8.2-1.3 2.2-5.7 2.2-9.8-.2-4.1-2.4-6.3-6.1-5-8.2zM19.4 7.8c1.3 2.2-.9 5.8-5 8.2-4.1 2.4-8.5 2.4-9.8.2-1.3-2.2.9-5.8 5-8.2 4.1-2.4 8.5-2.4 9.8-.2z' },
  { id: 'molecule', label: 'Molecule', category: 'science', keywords: 'molecule chemistry compound drug ligand structure network pharmacology', path: 'M12 5.5 17.5 8.7v6.6L12 18.5l-5.5-3.2V8.7zM12 5.5V2.8M17.5 8.7l2.5-1.5M17.5 15.3l2.5 1.5M6.5 15.3 4 16.8' },
  { id: 'cell', label: 'Single cell', category: 'science', keywords: 'cell single-cell biology organoid nucleus scRNA tissue', path: 'M12 3.5c4.7 0 8.5 3.6 8.5 8.3 0 4.9-3.6 8.7-8.6 8.7-4.8 0-8.4-3.7-8.4-8.5 0-4.9 3.8-8.5 8.5-8.5zM11.5 11.5a2.8 2.8 0 1 0 0 .01M15.8 8.2h.01M8.2 15.5h.01M15.6 15.6h.01' },
  { id: 'scatter', label: 'Scatter / UMAP', category: 'science', keywords: 'scatter umap tsne pca cluster clustering bioinformatics plot embeddings', path: 'M4 4v16h16M8.5 14.5h.01M10.5 12.5h.01M8.5 11.5h.01M15.5 8.5h.01M17.5 9.5h.01M16.5 6.8h.01M13.8 14.8h.01' },
  { id: 'wave', label: 'Signal / Wave', category: 'science', keywords: 'wave signal ecg eeg spectrum spectroscopy time series audio sensor', path: 'M3 12h3l2-6 3 12 2.8-9 2.2 5 1.5-2H21' },
  { id: 'brain', label: 'Brain / AI', category: 'science', keywords: 'brain ai ml neural model intelligence neuro cognitive', path: 'M9.5 4.5a3 3 0 0 0-3 3c0 .3.04.6.12.88A3 3 0 0 0 4.5 11.2c0 1.1.6 2.05 1.5 2.55a3 3 0 0 0 2.5 4.75h1a2.5 2.5 0 0 0 2.5-2.5V6.5a2 2 0 0 0-2.5-2zM14.5 4.5a3 3 0 0 1 3 3c0 .3-.04.6-.12.88a3 3 0 0 1 2.12 2.82c0 1.1-.6 2.05-1.5 2.55a3 3 0 0 1-2.5 4.75h-1a2.5 2.5 0 0 1-2.5-2.5V6.5a2 2 0 0 1 2.5-2z' },
  { id: 'telescope', label: 'Telescope', category: 'science', keywords: 'telescope astronomy space observation astrophysics optics research', path: 'M4 13.5 17.5 7l2.5 5.2L6.5 18.7zM11.5 16.2 9 20.5M13.5 15.2l3 5.3M15.5 8l2 4.2' },
  { id: 'globe', label: 'Globe / Climate', category: 'science', keywords: 'globe earth climate co2 geo world web map environment', path: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM3.5 12h17M12 3c2.4 2.6 3.6 5.6 3.6 9s-1.2 6.4-3.6 9c-2.4-2.6-3.6-5.6-3.6-9S9.6 5.6 12 3z' },
  { id: 'leaf', label: 'Ecology / Bio', category: 'science', keywords: 'leaf ecology plant nature botany sustainability environment', path: 'M19.5 4.5c-6.5 0-12 3.5-13.5 10.5-.3 1.5.7 2.8 2.2 2.5C15.2 16 19.5 11 19.5 4.5zM5 19.5c2.5-3.5 5.5-6.5 9.5-9' },
  { id: 'heart', label: 'Clinical / Med', category: 'science', keywords: 'heart health clinical medical medicine hospital care patient', path: 'M12 19.5s-7.5-4.7-7.5-10A4.3 4.3 0 0 1 12 6.8a4.3 4.3 0 0 1 7.5 2.7c0 5.3-7.5 10-7.5 10z' },
  { id: 'book', label: 'Papers / Docs', category: 'science', keywords: 'book paper literature reading library manuscript citation', path: 'M5 5.5A2 2 0 0 1 7 3.5h12v14H7a2 2 0 0 0-2 2zM5 19.5v-14M19 17.5v3H7M9 7.5h6' },
  { id: 'graduation', label: 'Academic / Study', category: 'science', keywords: 'graduation course learn study teaching university thesis', path: 'M2.5 9.5 12 5l9.5 4.5L12 14 2.5 9.5zM6 11.2v4.3c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-4.3M20 10.5v5' },
  { id: 'calculator', label: 'Math / Stats', category: 'science', keywords: 'calculator math statistics quantitative modeling formula finance', path: 'M6 3.5h12a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5zM8 7.5h8M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01' },

  // Business, Analytics & Operations
  { id: 'chart', label: 'Bar chart', category: 'business', keywords: 'chart analytics stats statistics plot data metrics demand graph', path: 'M4 4v16h16M8 16v-5M12 16V8M16 16v-3' },
  { id: 'trending', label: 'Growth / KPI', category: 'business', keywords: 'trending growth revenue kpi forecast stock market finance sales', path: 'M3.5 16.5 9.5 10.5l4 4 7-7M15.5 7.5h5v5' },
  { id: 'dollar', label: 'Finance / Grant', category: 'business', keywords: 'dollar money finance grant budget billing pricing cost revenue', path: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v10M14.8 9.4c-.5-.8-1.4-1.2-2.6-1.2-1.6 0-2.7.7-2.7 1.8 0 1.2 1 1.6 2.7 2 1.7.4 2.7.9 2.7 2 0 1.2-1.1 1.9-2.8 1.9-1.3 0-2.3-.5-2.8-1.3' },
  { id: 'briefcase', label: 'Business / Work', category: 'business', keywords: 'briefcase work business product team company client', path: 'M4.5 8h15A1.5 1.5 0 0 1 21 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-9A1.5 1.5 0 0 1 4.5 8zM9 8V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v2M3 13h18' },
  { id: 'building', label: 'Organization', category: 'business', keywords: 'building enterprise org company institute campus office', path: 'M5 20V5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5V20M3 20h18M9 8h1.5M13.5 8H15M9 12h1.5M13.5 12H15M10 20v-4h4v4' },
  { id: 'users', label: 'Team / Cohort', category: 'business', keywords: 'users team cohort customers patients crm hr group people', path: 'M9 11a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM3.5 19.5a5.5 5.5 0 0 1 11 0M16 10.5a2.6 2.6 0 1 0 0-5.2M17 14.5a4.5 4.5 0 0 1 3.5 5' },
  { id: 'target', label: 'Goal / OKR', category: 'business', keywords: 'target okr goal strategy milestone precision focus', path: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9zM12 11.2a.8.8 0 1 0 0 1.6.8.8 0 1 0 0-1.6z' },
  { id: 'scale', label: 'Eval / Legal', category: 'business', keywords: 'scale eval benchmark compare finance law compliance justice', path: 'M12 4v16M5 7h14M7 7 4.5 13h5L7 7zM17 7l-2.5 6h5L17 7zM8.5 20h7' },
  { id: 'shield', label: 'Security / Audit', category: 'business', keywords: 'shield security compliance audit privacy irb governance protect', path: 'M12 3.5 5 6.5v5.2c0 4.4 2.9 7.8 7 8.8 4.1-1 7-4.4 7-8.8V6.5zM9.2 12.2l2 2 3.8-4' },
  { id: 'package', label: 'Product / Ops', category: 'business', keywords: 'package product supply chain logistics shipping delivery release box', path: 'M12 3.5 4.5 7.5v9L12 20.5l7.5-4v-9zM4.5 7.5 12 11.5l7.5-4M12 11.5v9' },
  { id: 'document', label: 'Report / Notes', category: 'business', keywords: 'document notes report proposal memo draft markdown writing', path: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h4' },
  { id: 'pencil', label: 'Writing', category: 'business', keywords: 'pencil write edit draft copy blog article editorial', path: 'M4.5 19.5h4l10-10a2.83 2.83 0 0 0-4-4l-10 10zM13 7l4 4' },
  { id: 'compass', label: 'Explore', category: 'business', keywords: 'compass explore discovery navigation strategy research', path: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM15.8 8.2l-2.3 5.3-5.3 2.3 2.3-5.3 5.3-2.3z' },
  { id: 'rocket', label: 'Launch', category: 'business', keywords: 'rocket launch startup release fast ship venture', path: 'M14.5 4.5c2.8-.6 5-.4 5-.4s.2 2.2-.4 5c-.7 3.2-2.7 5.7-5.6 7.4L10 13c1.7-2.9 4.2-4.9 7.4-5.6M10 13l-2.5.5L5 11l3-2.5M11 14l-.5 2.5L13 19l2.5-3M6.5 17.5c-1.2.4-2 .4-2 .4s0-.8.4-2' },
  { id: 'star', label: 'Star', category: 'business', keywords: 'star milestone featured highlight favorite flagship', path: 'M12 3.8 14.5 9l5.7.8-4.1 4 1 5.7L12 16.8 6.9 19.5l1-5.7-4.1-4L9.5 9z' },
];

const iconMap = new Map(PROJECT_AVATAR_ICONS.map(item => [item.id, item]));
const validColors = new Set<ProjectAvatarColor>(PROJECT_AVATAR_COLORS.map(c => c.id));
const validImageUrlRe = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;

// Protected resource: browser localStorage quota (~5 MiB per origin). Each uploaded avatar is
// center-cropped to 128x128px and capped well under 96 KiB so dozens of projects stay fast.
export const avatarImageLimits = {
  maxInputBytes: 5 * 1024 * 1024,
  targetSizePx: 128,
  maxDataUrlChars: 96_000,
};

const AVATAR_STORAGE_KEY = 'rho.projects.avatars.v1';
const avatarListeners = new Set<() => void>();

function readAllAvatars(): Record<string, ProjectAvatarConfig> {
  try {
    const raw = JSON.parse(localStorage.getItem(AVATAR_STORAGE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, ProjectAvatarConfig> = {};
    for (const [id, entry] of Object.entries(raw)) {
      if (!id || !entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const next: ProjectAvatarConfig = {};
      if (typeof e.color === 'string' && validColors.has(e.color as ProjectAvatarColor)) next.color = e.color as ProjectAvatarColor;
      if (typeof e.icon === 'string' && (e.icon === 'initials' || iconMap.has(e.icon))) next.icon = e.icon;
      if (typeof e.glyph === 'string' && e.glyph.trim()) next.glyph = [...e.glyph.trim()].slice(0, 2).join('');
      if (typeof e.image === 'string' && e.image.length <= avatarImageLimits.maxDataUrlChars && validImageUrlRe.test(e.image)) {
        next.image = e.image;
      }
      if (next.color || next.icon || next.glyph || next.image) out[id] = next;
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllAvatars(map: Record<string, ProjectAvatarConfig>): boolean {
  try {
    localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(map));
  } catch {
    return false;
  }
  for (const listener of avatarListeners) listener();
  return true;
}

export function setProjectAvatar(projectId: string, patch: ProjectAvatarConfig | null): boolean {
  const current = readAllAvatars();
  if (!patch) {
    delete current[projectId];
  } else {
    const prev = current[projectId] ?? {};
    const merged: ProjectAvatarConfig = { ...prev, ...patch };
    if (patch.image !== undefined) {
      if (patch.image && patch.image.length <= avatarImageLimits.maxDataUrlChars && validImageUrlRe.test(patch.image)) {
        merged.image = patch.image;
        delete merged.icon;
        delete merged.glyph;
      } else {
        delete merged.image;
      }
    }
    if (patch.glyph !== undefined) {
      const trimmed = [...patch.glyph.trim()].slice(0, 2).join('');
      if (trimmed) {
        merged.glyph = trimmed;
        delete merged.icon;
        delete merged.image;
      } else {
        delete merged.glyph;
      }
    }
    if (patch.icon !== undefined) {
      merged.icon = patch.icon;
      delete merged.glyph;
      delete merged.image;
    }
    if (!merged.color && !merged.icon && !merged.glyph && !merged.image) delete current[projectId];
    else current[projectId] = merged;
  }
  return writeAllAvatars(current);
}

export function useProjectAvatars(): Record<string, ProjectAvatarConfig> {
  const [avatars, setAvatars] = useState<Record<string, ProjectAvatarConfig>>(readAllAvatars);
  useEffect(() => {
    const sync = () => setAvatars(readAllAvatars());
    avatarListeners.add(sync);
    const onStorage = (event: StorageEvent) => {
      if (event.key === AVATAR_STORAGE_KEY) sync();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      avatarListeners.delete(sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return avatars;
}

export function defaultProjectColor(_seed: string): ProjectAvatarColor {
  return 'neutral';
}

export function defaultProjectIcon(_name: string): string {
  return 'folder';
}

export function resolveProjectAvatar(project: ProjectSummary, custom?: ProjectAvatarConfig) {
  const name = projectName(project);
  const color = custom?.color ?? defaultProjectColor(project.id + name);
  const image = custom?.image;
  const glyph = image ? undefined : custom?.glyph;
  const icon = image || glyph ? undefined : (custom?.icon ?? defaultProjectIcon(name));
  const customized = Boolean(custom && (custom.color || custom.icon || custom.glyph || custom.image));
  return { color, icon, glyph, image, customized };
}

async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Choose a PNG, JPEG, WebP, GIF, or SVG image.');
  }
  if (file.size > avatarImageLimits.maxInputBytes) {
    throw new Error('Image is larger than 5 MB. Choose a smaller file.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode this image file.'));
      el.src = objectUrl;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) throw new Error('Image has empty dimensions.');
    const size = avatarImageLimits.targetSizePx;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processing is unavailable in this browser.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const side = Math.min(w, h);
    const sx = (w - side) / 2;
    const sy = (h - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    let dataUrl = canvas.toDataURL('image/webp', 0.86);
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/png');
    }
    if (dataUrl.length > avatarImageLimits.maxDataUrlChars) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    }
    if (dataUrl.length > avatarImageLimits.maxDataUrlChars || !validImageUrlRe.test(dataUrl)) {
      throw new Error('Processed image exceeds the local avatar size budget.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function AvatarGlyphSvg({ iconId, size }: { iconId: string; size: number }) {
  const def = iconMap.get(iconId) ?? PROJECT_AVATAR_ICONS[0]!;
  const isFolder = def.id === 'folder';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={isFolder ? '1.65' : '1.75'} strokeLinecap="round" strokeLinejoin="round">
      {isFolder && <path d={def.path} fill="currentColor" fillOpacity="0.14" stroke="none" />}
      <path d={def.path} />
    </svg>
  );
}

const iconSizes: Record<'tiny' | 'sm' | 'md' | 'lg', number> = {
  tiny: 14,
  sm: 15,
  md: 15,
  lg: 20,
};

export function avatarInitials(name: string): string {
  return name.split(/[\s_.-]+/).filter(Boolean).slice(0, 2).map(w => [...w][0]!.toUpperCase()).join('') || 'P';
}

export function ProjectAvatarVisual({
  color,
  icon,
  glyph,
  image,
  customized = false,
  size = 'md',
  mark = 'P',
  monogramWhenDefault = false,
  className = '',
  children,
}: {
  color: ProjectAvatarColor;
  icon?: string;
  glyph?: string;
  image?: string;
  customized?: boolean;
  size?: 'tiny' | 'sm' | 'md' | 'lg';
  mark?: string;
  monogramWhenDefault?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const usePlainFolder = !customized && !image && !glyph && (!icon || icon === 'folder') && (size === 'sm' || size === 'tiny');
  const useDefaultMonogram = monogramWhenDefault && !customized && !image && !glyph && (!icon || icon === 'folder');
  const effectiveIcon = useDefaultMonogram ? 'initials' : icon;
  return (
    <span
      className={`pa-avatar pa-${size} tone-${color}${image ? ' has-image' : ''}${usePlainFolder ? ' is-plain' : ''}${useDefaultMonogram ? ' is-monogram' : ''}${className ? ' ' + className : ''}`}
      aria-hidden="true"
    >
      {image ? (
        <img className="pa-image" src={image} alt="" />
      ) : glyph ? (
        <span className="pa-glyph">{glyph}</span>
      ) : effectiveIcon === 'initials' ? (
        <span className="pa-initials">{mark}</span>
      ) : (
        <AvatarGlyphSvg iconId={effectiveIcon ?? 'folder'} size={iconSizes[size]} />
      )}
      {children}
    </span>
  );
}

export function ProjectAvatar({
  project,
  size = 'md',
  mark,
  monogramWhenDefault = false,
  className = '',
  children,
}: {
  project: ProjectSummary;
  size?: 'tiny' | 'sm' | 'md' | 'lg';
  mark?: string;
  monogramWhenDefault?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const avatars = useProjectAvatars();
  const { color, icon, glyph, image, customized } = resolveProjectAvatar(project, avatars[project.id]);
  const fallbackMark = mark ?? avatarInitials(projectName(project));
  return (
    <ProjectAvatarVisual
      color={color}
      icon={icon}
      glyph={glyph}
      image={image}
      customized={customized}
      size={size}
      mark={fallbackMark}
      monogramWhenDefault={monogramWhenDefault}
      className={className}
    >
      {children}
    </ProjectAvatarVisual>
  );
}

const categoryTabs: ReadonlyArray<{ id: ProjectAvatarCategory; label: string }> = [
  { id: 'all', get label() { return uiText("All"); } },
  { id: 'science', get label() { return uiText("Science"); } },
  { id: 'business', get label() { return uiText("Business"); } },
  { id: 'dev', get label() { return uiText("Dev"); } },
];

export function ProjectAvatarPickerPopover({
  open,
  anchor,
  portal = true,
  value,
  initialsMark,
  uploading,
  uploadError,
  onClose,
  onPickColor,
  onPickIcon,
  onChangeGlyph,
  onRequestUpload,
  onReset,
}: {
  open: boolean;
  anchor: HTMLElement | null;
  portal?: boolean;
  value: { color: ProjectAvatarColor; icon?: string; glyph?: string; image?: string; customized: boolean };
  initialsMark: string;
  uploading: boolean;
  uploadError: string;
  onClose: (refocus: boolean) => void;
  onPickColor: (color: ProjectAvatarColor) => void;
  onPickIcon: (iconId: string) => void;
  onChangeGlyph: (glyph: string) => void;
  onRequestUpload: () => void;
  onReset: () => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ProjectAvatarCategory>('all');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]);

  const filteredIcons = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PROJECT_AVATAR_ICONS.filter(item => {
      if (!q && category !== 'all' && item.category !== category) return false;
      if (!q) return true;
      return item.label.toLowerCase().includes(q) || item.id.includes(q) || item.keywords.includes(q) || item.category.includes(q);
    });
  }, [query, category]);

  return (
    <AnchoredPopover
      open={open}
      anchor={anchor}
      portal={portal}
      placement="bottom-start"
      role="dialog"
      label={uiText("Choose project icon, color, or image")}
      className="pa-popover"
      onClose={onClose}
    >
      <div className="pa-search-wrap">
        <Icon name="search" size={14} />
        <input
          ref={searchRef}
          type="search"
          className="pa-search-input"
          placeholder={uiText("Search icons (dna, umap, finance…)")}
          aria-label={uiText("Search icons")}
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>

      <div className="pa-swatches" role="group" aria-label={uiText("Avatar color")}>
        {PROJECT_AVATAR_COLORS.map(c => {
          const active = value.color === c.id;
          return (
            <button
              key={c.id}
              type="button"
              className={'pa-swatch tone-' + c.id + (active ? ' active' : '')}
              aria-label={c.label}
              aria-pressed={active}
              title={c.label}
              onClick={() => onPickColor(c.id)}
            />
          );
        })}
      </div>

      {!query.trim() && (
        <div className="pa-cat-tabs" role="tablist" aria-label={uiText("Icon category")}>
          {categoryTabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={category === tab.id}
              className={'pa-cat-tab' + (category === tab.id ? ' active' : '')}
              onClick={() => setCategory(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      <div className="pa-icon-grid" role="group" aria-label={uiText("Avatar icon")}>
        {filteredIcons.map(item => {
          const active = !value.image && !value.glyph && value.icon === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={'pa-icon-opt' + (active ? ' active tone-' + value.color : '')}
              aria-label={item.label}
              aria-pressed={active}
              title={item.label}
              onClick={() => onPickIcon(item.id)}
            >
              <AvatarGlyphSvg iconId={item.id} size={17} />
            </button>
          );
        })}
        {filteredIcons.length === 0 && (
          <p className="pa-icon-empty">{uiText("No matching icons")}</p>
        )}
      </div>

      {uploadError && <p className="inline-error pa-upload-err" role="alert">{uploadError}</p>}

      <div className="pa-popover-foot">
        <button
          type="button"
          className={'pa-mode-chip' + (value.image ? ' active' : '')}
          disabled={uploading}
          onClick={onRequestUpload}
        >
          <Icon name="image" size={12} />
          <span>{uploading ? '…' : uiText("Upload")}</span>
        </button>
        <button
          type="button"
          className={'pa-mode-chip' + (!value.image && !value.glyph && value.icon === 'initials' ? ' active' : '')}
          aria-pressed={!value.image && !value.glyph && value.icon === 'initials'}
          onClick={() => onPickIcon('initials')}
        >
          {initialsMark}
        </button>
        <input
          type="text"
          className="pa-glyph-input"
          placeholder={uiText("Emoji / text")}
          aria-label={uiText("Custom emoji or text")}
          maxLength={6}
          value={value.glyph ?? ''}
          onChange={e => onChangeGlyph(e.target.value)}
        />
        {value.customized && (
          <button type="button" className="text-button pa-reset-btn" onClick={onReset}>
            {uiText("Reset")}
          </button>
        )}
      </div>
    </AnchoredPopover>
  );
}

export function ProjectAvatarPickerButton({
  value,
  name,
  disabled = false,
  onChange,
  onOpenChange,
}: {
  value: ProjectAvatarConfig | null;
  name: string;
  disabled?: boolean;
  onChange: (next: ProjectAvatarConfig | null) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const setPickerOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    setOpen(prev => {
      const value = typeof next === 'function' ? next(prev) : next;
      if (value !== prev) onOpenChange?.(value);
      return value;
    });
  };
  const initialsMark = avatarInitials(name || 'P');
  const resolved = {
    color: value?.color ?? 'neutral',
    image: value?.image,
    glyph: value?.image ? undefined : value?.glyph,
    icon: value?.image || value?.glyph ? undefined : (value?.icon ?? 'folder'),
    customized: Boolean(value && (value.color || value.icon || value.glyph || value.image)),
  };

  function mergePatch(patch: ProjectAvatarConfig | null) {
    setUploadError('');
    if (!patch) { onChange(null); return; }
    const merged: ProjectAvatarConfig = { ...(value ?? {}), ...patch };
    if (patch.image !== undefined) {
      if (patch.image) { delete merged.icon; delete merged.glyph; } else delete merged.image;
    }
    if (patch.glyph !== undefined) {
      const trimmed = [...patch.glyph.trim()].slice(0, 2).join('');
      if (trimmed) { merged.glyph = trimmed; delete merged.icon; delete merged.image; } else delete merged.glyph;
    }
    if (patch.icon !== undefined) {
      merged.icon = patch.icon;
      delete merged.glyph;
      delete merged.image;
    }
    onChange(!merged.color && !merged.icon && !merged.glyph && !merged.image ? null : merged);
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadError('');
    try {
      const dataUrl = await compressAvatarFile(file);
      mergePatch({ image: dataUrl });
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Could not use that image.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        className="visually-hidden"
        aria-label={uiText("Upload project avatar image")}
        onChange={e => void handleFileChange(e)}
      />
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={'pa-inline-picker' + (open ? ' open' : '')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={uiText("Choose project icon, color, or image")}
        title={uiText("Click to change project icon, color, or image")}
        onClick={() => setPickerOpen(v => !v)}
      >
        <ProjectAvatarVisual
          color={resolved.color}
          icon={resolved.icon}
          glyph={resolved.glyph}
          image={resolved.image}
          customized={resolved.customized}
          size="sm"
          mark={initialsMark}
        />
      </button>
      <ProjectAvatarPickerPopover
        open={open}
        anchor={triggerRef.current}
        portal={false}
        value={resolved}
        initialsMark={initialsMark}
        uploading={uploading}
        uploadError={uploadError}
        onClose={refocus => {
          setPickerOpen(false);
          if (refocus) triggerRef.current?.focus({ preventScroll: true });
        }}
        onPickColor={color => mergePatch({ color })}
        onPickIcon={icon => mergePatch({ icon })}
        onChangeGlyph={glyph => mergePatch({ glyph })}
        onRequestUpload={() => fileInputRef.current?.click()}
        onReset={() => mergePatch(null)}
      />
    </>
  );
}

export function ProjectAppearanceEditor({ project }: { project: ProjectSummary }) {
  const avatars = useProjectAvatars();
  const custom = avatars[project.id];
  const resolved = resolveProjectAvatar(project, custom);
  const name = projectName(project);
  const [open, setOpen] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialsMark = avatarInitials(name);

  useEffect(() => {
    if (open) setUploadError('');
  }, [open]);

  const activeColorLabel = PROJECT_AVATAR_COLORS.find(c => c.id === resolved.color)?.label ?? 'Default';
  const activeIconLabel = resolved.image
    ? 'Uploaded image'
    : resolved.glyph
      ? `Custom (${resolved.glyph})`
      : resolved.icon === 'initials'
        ? `Initials (${initialsMark})`
        : iconMap.get(resolved.icon ?? 'folder')?.label ?? 'Folder';

  const pickColor = useCallback((color: ProjectAvatarColor) => {
    setUploadError('');
    setProjectAvatar(project.id, { color });
  }, [project.id]);

  const pickIcon = useCallback((iconId: string) => {
    setUploadError('');
    setProjectAvatar(project.id, { icon: iconId });
  }, [project.id]);

  const handleFileChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadError('');
    try {
      const dataUrl = await compressAvatarFile(file);
      const saved = setProjectAvatar(project.id, { image: dataUrl });
      if (!saved) setUploadError('Browser storage is full — remove an older custom image first.');
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Could not use that image.');
    } finally {
      setUploading(false);
    }
  }, [project.id]);

  return (
    <div className="pa-editor">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        className="visually-hidden"
        aria-label={uiText("Upload project avatar image")}
        onChange={e => void handleFileChange(e)}
      />
      <div className="pa-identity-row">
        <button
          ref={triggerRef}
          type="button"
          className={'pa-avatar-trigger' + (open ? ' open' : '')}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Customize icon and color for ${name}`}
          title={uiText("Click to change project icon, color, or image")}
          onClick={() => setOpen(v => !v)}
        >
          <ProjectAvatar project={project} size="lg" mark={initialsMark} />
          <span className="pa-edit-badge" aria-hidden="true">
            <Icon name="pencil" size={10} stroke={2} />
          </span>
        </button>
        <div className="pa-identity-meta">
          <strong>{name}</strong>
          <small>{activeIconLabel}{resolved.image ? '' : ` · ${activeColorLabel}`}{resolved.customized ? '' : ' (auto)'}</small>
        </div>
        <div className="pa-identity-actions">
          <button type="button" className="small-button" onClick={() => setOpen(v => !v)}>
            <span>{uiText("Customize")}</span>
          </button>
          <button
            type="button"
            className="small-button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="image" size={13} />
            <span>{uploading ? 'Uploading…' : resolved.image ? 'Change image' : 'Upload image'}</span>
          </button>
          {resolved.customized && (
            <button type="button" className="text-button" onClick={() => { setUploadError(''); setProjectAvatar(project.id, null); }}>
              {uiText("Reset")}
            </button>
          )}
        </div>
      </div>
      {uploadError && !open && <p className="inline-error pa-upload-err" role="alert">{uploadError}</p>}

      <ProjectAvatarPickerPopover
        open={open}
        anchor={triggerRef.current}
        portal={false}
        value={resolved}
        initialsMark={initialsMark}
        uploading={uploading}
        uploadError={uploadError}
        onClose={refocus => {
          setOpen(false);
          if (refocus) triggerRef.current?.focus({ preventScroll: true });
        }}
        onPickColor={pickColor}
        onPickIcon={pickIcon}
        onChangeGlyph={glyph => { setUploadError(''); setProjectAvatar(project.id, { glyph }); }}
        onRequestUpload={() => fileInputRef.current?.click()}
        onReset={() => { setUploadError(''); setProjectAvatar(project.id, null); }}
      />
    </div>
  );
}
