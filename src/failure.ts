import path from 'node:path';
import { sqliteCode } from './sqlite.js';
import { recovery } from './storage/policy.js';

export interface ExplainFailureOptions {
  readOnly?: boolean;
  root?: string;
  fallback?: string;
}

function projectRelative(root: string | undefined, target: string | undefined): { rel: string; internal: boolean } | undefined {
  if (!root || !target) return undefined;
  const rel = path.relative(root, target).split(path.sep).join('/');
  if (!rel || rel === '.' || rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return undefined;
  return { rel, internal: rel === '.rho' || rel.startsWith('.rho/') };
}

// Filesystem, CSV parser and SQLite refusals say what to check or change;
// anything else keeps a conservative fallback without guessing what happened.
export function explainFailure(e: any, options: ExplainFailureOptions = {}): [string, string, Record<string, unknown>] {
  const code = typeof e?.code === 'string' ? e.code : undefined;
  const sqlCode = sqliteCode(e);
  const target = typeof e?.path === 'string' ? e.path : undefined;
  const where = target ? ` ${target}` : '';
  const rel = options.readOnly ? projectRelative(options.root, target) : undefined;
  switch (code) {
    case 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH':
    case 'CSV_RECORD_INCONSISTENT_COLUMNS':
      return ['invalid', 'Rows have different numbers of fields. Open Text to inspect the separators and quotes.', { code }];
    case 'CSV_QUOTE_NOT_CLOSED':
    case 'CSV_INVALID_CLOSING_QUOTE':
    case 'INVALID_OPENING_QUOTE':
    case 'CSV_NON_TRIMABLE_CHAR_AFTER_CLOSING_QUOTE':
      return ['invalid', 'The table has inconsistent quoting. Open Text to inspect the original lines.', { code }];
    case 'CSV_MAX_RECORD_SIZE':
      return ['limit', 'A row exceeds the table record byte limit. Open Text to inspect the file.', { code, limit: 'maxRecordBytes' }];
    case 'ENOENT':
      if (options.readOnly) {
        if (rel?.internal) return ['storage', 'A retained snapshot or project record is missing. Check the original files before retrying.', { code }];
        if (rel) return ['not_found', 'The original file could not be found. Check Files before retrying.', { code, path: rel.rel }];
        return ['not_found', 'The requested file could not be found.', { code }];
      }
      return ['not_found', `Nothing exists at${where || ' the requested path'}.`, { code, path: target }];
    case 'EACCES':
    case 'EPERM':
      if (options.readOnly) {
        return ['scope', 'Rho may not read this file. Check the folder permissions.', { code, ...(rel && !rel.internal ? { path: rel.rel } : {}) }];
      }
      return ['scope', `Rho may not write${where}. Check the folder's permissions, or run Rho outside a restricting sandbox.`, { code, path: target, remedy: 'Grant the process write access to that folder, or select a folder it already owns.' }];
    case 'ELOOP':
      return ['scope', 'Symbolic links are not supported at this boundary.', { code }];
    case 'ENOSPC':
      return ['limit', 'The disk has no space left for this write.', { code, limit: 'disk' }];
    case 'EROFS':
      return ['scope', `The volume holding${where} is read-only.`, { code, path: target }];
    case 'EMFILE':
    case 'ENFILE':
      return ['limit', 'Too many files are open for this process.', { code }];
  }
  if (code?.startsWith('CSV_')) {
    return ['invalid', 'The table could not be parsed as delimited text. Open Text to inspect the original lines.', { code }];
  }
  if (sqlCode === 'SQLITE_BUSY' || sqlCode === 'SQLITE_LOCKED') {
    return ['unavailable', 'Project records are temporarily busy. Try again in a moment.', { code: sqlCode }];
  }
  if (sqlCode === 'SQLITE_CORRUPT' || sqlCode === 'SQLITE_NOTADB') {
    return ['storage', recovery, { code: sqlCode }];
  }
  return ['storage', options.fallback ?? 'The operation could not be confirmed; retain the original identity and inspect its state.', code ? { code } : {}];
}
