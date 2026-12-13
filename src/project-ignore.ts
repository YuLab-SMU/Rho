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

export interface IgnoreRule {
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

function globToRegex(pattern: string, anchored: boolean): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2; }
        else { out += '.*'; i += 1; }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += '\\' + ch;
    } else {
      out += ch;
    }
  }
  return new RegExp(anchored ? `^${out}$` : `(?:^|/)${out}$`);
}

export function compileIgnoreRules(content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    }
    if (!line) continue;
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.replace(/\/+$/, '');
    if (!line) continue;
    const leadingSlash = line.startsWith('/');
    if (leadingSlash) line = line.slice(1);
    const anchored = leadingSlash || line.includes('/');
    rules.push({ negated, dirOnly, anchored, regex: globToRegex(line, anchored) });
  }
  return rules;
}

export type ProjectIgnoreMatcher = (relPath: string, isDir: boolean) => boolean;

export function createProjectIgnoreMatcher(rules: readonly IgnoreRule[]): ProjectIgnoreMatcher {
  if (!rules.length) return () => false;
  return (relPath: string, isDir: boolean) => {
    const clean = relPath.replace(/\\/g, '/').replace(/^@[^/]+\//, '').replace(/^\.?\//, '').replace(/\/+$/, '');
    if (!clean) return false;
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDir) continue;
      if (rule.regex.test(clean)) ignored = !rule.negated;
    }
    return ignored;
  };
}
