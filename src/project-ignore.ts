// Shared runtime-noise filter used across conversation disk snapshots, evidence capture,
// Work Graph file walking, and historical turn-file replay. Keeps bytecode, interpreter
// caches and OS metadata files from polluting turn artifacts or <rho_work_state_digest>.
// Browser-safe: must not import `node:*` modules.

export const IGNORED_PROJECT_DIRS = new Set([
  '.rho',
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.Rproj.user',
  '.ipynb_checkpoints',
]);

const IGNORED_FILE_BASENAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.Rhistory',
  '.RDataTmp',
]);

const IGNORED_FILE_EXT_RE = /\.(?:pyc|pyo|pyd)$/i;

export function isIgnoredProjectEntry(name: string, isDir = false): boolean {
  if (IGNORED_PROJECT_DIRS.has(name)) return true;
  if (!isDir && (IGNORED_FILE_BASENAMES.has(name) || IGNORED_FILE_EXT_RE.test(name))) return true;
  return false;
}

export function isIgnoredProjectPath(relPath: string): boolean {
  const clean = relPath.replace(/\\/g, '/').replace(/^@[^/]+\//, '').replace(/^\.?\//, '');
  if (!clean) return false;
  const parts = clean.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (IGNORED_PROJECT_DIRS.has(part)) return true;
    if (i === parts.length - 1 && (IGNORED_FILE_BASENAMES.has(part) || IGNORED_FILE_EXT_RE.test(part))) return true;
  }
  return false;
}

export type ProjectIgnoreMatcher = (relPath: string, isDir: boolean) => boolean;
