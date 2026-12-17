import * as fs from 'node:fs/promises';
import path from 'node:path';
import { confined, requireThat } from '@rho-workspace/plugin-contracts';
import type { Project } from './state.js';

export interface ManuscriptSetting {
  version: number;
  path: string | null;
  updatedAt: string;
  changeId: string;
}

export async function manuscriptFile(project: Project, reported: string) {
  const normalized = reported.replace(/\\/g, '/').trim();
  requireThat(normalized.length > 0 && normalized.length <= 1024 && !normalized.startsWith('/') && !/[:\u0000]/.test(normalized), 'scope', 'Choose a project-relative manuscript path.');
  const parts = normalized.split('/');
  requireThat(parts.every(part => part && !['.', '..', '.rho', '.git'].includes(part.toLowerCase())), 'scope', 'Choose an ordinary file inside this project or an attached source folder.');
  const alias = /^@([^/]+)\/(.+)$/.exec(normalized);
  const source = alias ? project.sources?.find(item => item.id === alias[1]) : undefined;
  requireThat(!parts[0]!.startsWith('@') || source, 'scope', 'That source folder is not attached to this project.');
  const root = source?.root ?? project.root;
  requireThat(await fs.realpath(root) === root, 'scope', 'This folder changed location. Select its current location first.');
  const relative = alias ? alias[2]! : normalized;
  const file = await confined(root, relative);
  const stat = await fs.stat(file);
  requireThat(stat.isFile(), 'invalid', 'Select a manuscript file, not a folder.');
  return { path: source ? '@' + source.id + '/' + path.relative(root, file).split(path.sep).join('/') : path.relative(root, file).split(path.sep).join('/'), file, stat };
}

export async function readManuscript(project: Project, documents: Array<{ id: string; path: string; dirty: boolean; version: number; revision?: number }> = []) {
  const selected = project.manuscript;
  const base = { version: selected?.version ?? 0, path: selected?.path ?? null, updatedAt: selected?.updatedAt ?? null };
  const empty = { status: 'unselected' as string, bytes: 0, modifiedAt: null as string | null, documentId: null as string | null, dirty: false, documentVersion: null as number | null, revision: null as number | null };
  if (!base.path) return { ...base, file: empty };
  const document = documents.find(item => item.path === base.path);
  const draft = { documentId: document?.id ?? null, dirty: document?.dirty ?? false, documentVersion: document?.version ?? null, revision: document?.revision ?? null };
  try {
    const { stat } = await manuscriptFile(project, base.path);
    return { ...base, file: { ...empty, ...draft, status: 'available', bytes: stat.size, modifiedAt: stat.mtime.toISOString() } };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT' || (error as { kind?: string }).kind === 'not_found';
    return { ...base, file: { ...empty, ...draft, status: missing ? 'missing' : 'unavailable' } };
  }
}
