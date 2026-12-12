import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { Project } from './state.js';
import { projectNotesPath } from './project-notes.js';

export type ProjectPathKind = 'folder' | 'managed-workspace';
export type SourcePathStatus = 'available' | 'missing' | 'moved';

export interface CompactProjectSource {
  id: string;
  alias: string;
  name: string;
  root: string;
}

export interface ProjectSourcePath extends CompactProjectSource {
  status: SourcePathStatus;
}

export interface ProjectRemotePlace {
  placeId: string;
  label: string;
  via: 'ssh' | 'serverctl';
  destination: string;
  folder: string;
  defaultFor: Array<'r' | 'python'>;
}

export interface ProjectPathsSummary {
  projectId: string;
  name: string;
  kind: ProjectPathKind;
  root: string;
  rootExists: boolean;
  notesPath: string;
  sources: ProjectSourcePath[];
  remotePlaces: ProjectRemotePlace[];
  conventions: {
    outputsGoIn: 'root';
    notesLinksBase: 'root';
    sourceAddressing: string;
  };
}

export const sourceAddressingConvention =
  'Write generated scripts, intermediate data, results, figures and project-notes.md inside root using project-relative paths; read attached source folders via their real disk root in R/Python/shell or via @<sourceId>/<relative> in Rho file/document APIs.';

export function projectKindOf(project: { workspace?: boolean }): ProjectPathKind {
  return project.workspace ? 'managed-workspace' : 'folder';
}

export function externalProjectSources(project: { root: string; sources?: ReadonlyArray<{ id: string; name?: string; root: string }> | null }): CompactProjectSource[] {
  const seen = new Set<string>();
  const out: CompactProjectSource[] = [];
  for (const s of project.sources ?? []) {
    if (!s?.id || !s?.root || s.root === project.root || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push({
      id: s.id,
      alias: '@' + s.id,
      name: s.name || path.basename(s.root) || s.root,
      root: s.root,
    });
  }
  return out;
}

export async function describeProjectPaths(
  project: { id: string; root: string; name?: string; workspace?: boolean; sources?: ReadonlyArray<{ id: string; name?: string; root: string }> | null },
  options: {
    readPlaces?: (projectRoot: string) => Promise<{
      places: Array<{ placeId: string; label?: string; via?: 'ssh' | 'serverctl'; destination: string; folder: string }>;
      use?: Partial<Record<'r' | 'python', string>>;
    } | null>;
  } = {},
): Promise<ProjectPathsSummary> {
  const rootExists = await fs.stat(project.root).then(s => s.isDirectory(), () => false);
  const external = externalProjectSources(project);
  const sources: ProjectSourcePath[] = await Promise.all(external.map(async src => {
    const current = await fs.realpath(src.root).catch(() => null);
    const status: SourcePathStatus = !current ? 'missing' : current === src.root ? 'available' : 'moved';
    return { ...src, status };
  }));
  const rawPlaces = rootExists && options.readPlaces ? await options.readPlaces(project.root).catch(() => null) : null;
  const remotePlaces: ProjectRemotePlace[] = (rawPlaces?.places ?? []).map(p => {
    const defaultFor: Array<'r' | 'python'> = [];
    if (rawPlaces?.use?.r === p.placeId) defaultFor.push('r');
    if (rawPlaces?.use?.python === p.placeId) defaultFor.push('python');
    return {
      placeId: p.placeId,
      label: p.label || p.placeId,
      via: p.via === 'serverctl' ? 'serverctl' : 'ssh',
      destination: p.destination,
      folder: p.folder,
      defaultFor,
    };
  });
  return {
    projectId: project.id,
    name: project.name ?? (path.basename(project.root) || 'Project'),
    kind: projectKindOf(project),
    root: project.root,
    rootExists,
    notesPath: projectNotesPath,
    sources,
    remotePlaces,
    conventions: {
      outputsGoIn: 'root',
      notesLinksBase: 'root',
      sourceAddressing: sourceAddressingConvention,
    },
  };
}

// Compact single-line path summary for Work Graph topology headers and `<rho_work_state_digest>`.
export function formatCompactPathsLine(project: { root: string; workspace?: boolean; sources?: Array<{ id: string; name?: string; root: string }> }): string {
  const kind = projectKindOf(project);
  const external = externalProjectSources({ root: project.root, sources: (project.sources ?? []).map(s => ({ id: s.id, name: s.name || path.basename(s.root) || s.root, root: s.root })) });
  const parts = [`Paths: root=${project.root}${kind === 'managed-workspace' ? ' [managed-workspace]' : ''}`];
  if (external.length) {
    parts.push('sources=' + external.slice(0, 6).map(s => `${s.alias}(${s.name}):${s.root}`).join(', ') + (external.length > 6 ? `, +${external.length - 6} more` : ''));
  }
  return parts.join(' | ');
}
