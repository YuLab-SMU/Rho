import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseExactNumeric } from '@rho-workspace/plugin-contracts/numeric';
import { analyzeScript, declaredFiles } from './script-io.js';
import { Language, Parser, type Node as SyntaxNode } from 'web-tree-sitter';
import { projectPath, type PathScope } from '../work-graph.js';
import type { WorkGraphSqliteStore } from './sqlite-store.js';

// Tree-sitter grammars are loaded per language. Workflow and SQL analysis
// recognizes a limited set of literal declarations without invoking a shell.
export type AstScriptLanguage = 'r' | 'python' | 'bash' | 'javascript' | 'typescript' | 'make' | 'sql' | 'snakemake' | 'nextflow' | 'ipynb';

export interface ScriptAstLineage {
  contentSha256: string;
  language: AstScriptLanguage;
  staticReads: string[];
  staticWrites: string[];
}

let ready: Promise<void> | undefined;
const languages = new Map<string, Promise<Language>>();
async function grammar(language: AstScriptLanguage) {
  await (ready ??= Parser.init());
  const key = language === 'typescript' ? 'tsx' : language;
  if (!languages.has(key)) languages.set(key, Language.load(fileURLToPath(
    new URL('../../assets/grammars/tree-sitter-' + key + '.wasm', import.meta.url))));
  return languages.get(key)!;
}

export function detectScriptLanguage(filePath: string): AstScriptLanguage | null {
  if (/\.(?:R|r|Rmd|qmd)$/i.test(filePath)) return 'r';
  if (/\.py$/i.test(filePath)) return 'python';
  if (/\.(sh|bash|zsh)$/i.test(filePath)) return 'bash';
  if (/\.(?:[cm]?js|jsx)$/i.test(filePath)) return 'javascript';
  if (/\.(?:[cm]?ts|tsx)$/i.test(filePath)) return 'typescript';
  if (/(?:^|\/)(?:gnu)?makefile$|\.mk$/i.test(filePath)) return 'make';
  if (/(?:^|\/)snakefile$|\.smk$/i.test(filePath)) return 'snakemake';
  if (/\.nf$/i.test(filePath)) return 'nextflow';
  if (/\.sql$/i.test(filePath)) return 'sql';
  if (/\.ipynb$/i.test(filePath)) return 'ipynb';
  return null;
}

const R_PATH_BUILDERS = new Set(['file.path', 'paste0', 'paste', 'here', 'path', 'fs_path']);
const R_READ_CALLS = new Set([
  'fread', 'read.csv', 'read.csv2', 'read.table', 'read.delim', 'read.delim2',
  'read_csv', 'read_csv2', 'read_tsv', 'read_delim', 'read_fwf', 'read_table',
  'read_lines', 'read_file', 'read_rds', 'readRDS', 'load', 'source',
  'vroom', 'vroom_lines', 'read_parquet', 'read_feather', 'read_ipc_stream',
  'read_csv_arrow', 'read_json_arrow', 'open_dataset',
  'read_excel', 'read_xls', 'read_xlsx', 'qread', 'readLines', 'Read10X', 'Read10X_h5', 'read_h5ad',
  'fromJSON', 'read_json', 'read_yaml', 'yaml.load_file',
]);
const R_WRITE_CALLS = new Set([
  'fwrite', 'write.csv', 'write.csv2', 'write.table',
  'write_csv', 'write_csv2', 'write_tsv', 'write_delim', 'write_lines', 'write_file',
  'write_rds', 'write_excel_csv', 'saveRDS', 'save', 'vroom_write',
  'write_parquet', 'write_feather', 'write_ipc_stream', 'write_csv_arrow', 'write_dataset',
  'qsave', 'writeLines', 'ggsave', 'png', 'pdf', 'cairo_pdf', 'svg', 'jpeg', 'tiff', 'bmp', 'cat',
  'write_json', 'write_yaml',
]);
const R_SECOND_ARG_SINKS = new Set([
  'fwrite', 'write.csv', 'write.csv2', 'write.table',
  'write_csv', 'write_csv2', 'write_tsv', 'write_delim', 'write_lines', 'write_file',
  'write_rds', 'write_excel_csv', 'saveRDS', 'vroom_write',
  'write_parquet', 'write_feather', 'write_ipc_stream', 'write_csv_arrow', 'write_dataset',
  'qsave', 'writeLines', 'write_json', 'write_yaml',
]);

const PY_PATH_BUILDERS = new Set(['Path', 'PurePath', 'PurePosixPath', 'join']);
const PY_READ_CALLS = new Set([
  'read_csv', 'scan_csv', 'read_parquet', 'scan_parquet', 'read_ipc', 'scan_ipc',
  'read_ndjson', 'scan_ndjson', 'read_json', 'read_excel', 'read_avro',
  'read_table', 'read_pandas', 'ParquetFile', 'read_feather', 'open_csv',
  'read_text', 'read_bytes', 'load', 'loadtxt', 'genfromtxt', 'fromfile',
  'read_h5ad', 'read_10x_mtx', 'read_10x_h5', 'read_loom',
]);
const PY_WRITE_CALLS = new Set([
  'to_csv', 'to_parquet', 'to_feather', 'to_excel', 'to_json', 'to_pickle', 'to_hdf',
  'write_csv', 'write_parquet', 'write_ipc', 'write_ndjson', 'write_json', 'write_excel',
  'sink_parquet', 'sink_csv', 'sink_ipc', 'sink_ndjson',
  'write_table', 'write_to_dataset', 'write_feather',
  'write_text', 'write_bytes', 'savefig', 'save', 'savez', 'savez_compressed', 'savetxt',
  'write_h5ad',
]);

// Keep path-like literals, including spaces and non-ASCII project names.
// projectPath still enforces the root/source boundary after constant folding.
const FILE_PATH_LOOK = /^(?:@[\w.-]+\/)?(?:[\p{L}\p{M}\p{N}_. -]+\/)*[\p{L}\p{M}\p{N}_. -]+\.[a-z0-9]{1,12}$|^(?:@[\w.-]+\/)?(?:[\p{L}\p{M}\p{N}_. -]+\/)+[\p{L}\p{M}\p{N}_. -]+$/iu;

function scopedConstants(outer: Map<string, string>, node: SyntaxNode) {
  const inner = new Map(outer);
  const parameters = node.childForFieldName('parameters');
  for (const param of parameters?.namedChildren ?? []) {
    if (!param) continue;
    const name = param.type === 'identifier' ? param : param.childForFieldName('name') ?? param.namedChild(0);
    if (name) inner.delete(name.text);
  }
  return inner;
}

const isRootDefault = (v: string | null | undefined): boolean =>
  v !== null && v !== undefined && /^(?:\.\/?|\s*)$/.test(v);

const stripLeadingDotSlash = (p: string): string => p.replace(/^(?:\.\/)+/, '');

function joinSegments(parts: string[], slashSep = '/'): string {
  if (slashSep !== '/') {
    return parts
      .map((p, idx) => (idx === 0 ? p.replace(/\/+$/, '') : p.replace(/^\/+|\/+$/g, '')))
      .filter(Boolean)
      .join(slashSep);
  }
  const cleaned: string[] = [];
  for (let idx = 0; idx < parts.length; idx++) {
    const raw = parts[idx]!;
    const trimmed = idx === 0
      ? raw.replace(/^(?:\.\/)+|\/+$/g, '')
      : raw.replace(/^(?:\.\/)+|^\/+|\/+$/g, '');
    if (!trimmed || trimmed === '.') continue;
    cleaned.push(trimmed);
  }
  if (cleaned.length > 0) return cleaned.join('/');
  return parts.some(p => isRootDefault(p)) ? '.' : '';
}

function unquoteStringNode(node: SyntaxNode): string | null {
  const contentParts: string[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (!child) continue;
    if (child.type === 'string_content') contentParts.push(child.text);
    else if (child.type === 'escape_sequence') {
      const esc = child.text;
      contentParts.push(esc === '\\n' ? '\n' : esc === '\\t' ? '\t' : esc === '\\\\' ? '\\' : esc.replace(/^\\/, ''));
    }
  }
  if (contentParts.length > 0) return contentParts.join('');
  const raw = node.text;
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }
  return null;
}

function analyzeRAst(root: SyntaxNode): { reads: string[]; writes: string[] } {
  let env = new Map<string, string>();
  const reads = new Set<string>();
  const writes = new Set<string>();

  const calleeName = (fnNode: SyntaxNode | null): string | null => {
    if (!fnNode) return null;
    if (fnNode.type === 'identifier') return fnNode.text;
    if (fnNode.type === 'namespace_operator') {
      const rhs = fnNode.childForFieldName('rhs');
      return rhs?.text ?? null;
    }
    return null;
  };

  const getCallArgs = (callNode: SyntaxNode): Array<{ name: string | null; value: SyntaxNode }> => {
    const argsNode = callNode.childForFieldName('arguments');
    if (!argsNode) return [];
    const out: Array<{ name: string | null; value: SyntaxNode }> = [];
    for (let i = 0; i < argsNode.childCount; i++) {
      const ch = argsNode.child(i);
      if (!ch || ch.type !== 'argument') continue;
      const val = ch.childForFieldName('value');
      if (!val) continue;
      const nm = ch.childForFieldName('name');
      out.push({ name: nm ? nm.text : null, value: val });
    }
    return out;
  };

  const evalRString = (node: SyntaxNode | null, depth = 0): string | null => {
    if (!node || depth > 8) return null;
    if (node.type === 'string') return unquoteStringNode(node);
    if (node.type === 'identifier') return env.get(node.text) ?? null;
    if (node.type === 'parenthesized_expression' || node.type === 'braced_expression') {
      if (node.type === 'braced_expression' && node.namedChildCount !== 1) return null;
      for (let i = 0; i < node.namedChildCount; i++) {
        const v = evalRString(node.namedChild(i), depth + 1);
        if (v !== null) return v;
      }
    }
    if (node.type === 'if_statement') {
      const cVal = evalRString(node.childForFieldName('consequence'), depth + 1);
      const aVal = evalRString(node.childForFieldName('alternative'), depth + 1);
      if (cVal !== null && cVal === aVal) return cVal;
      if ((cVal === null && isRootDefault(aVal)) || (aVal === null && isRootDefault(cVal))) return '.';
      return null;
    }
    if (node.type === 'call') {
      const fn = calleeName(node.childForFieldName('function'));
      if (!fn) return null;
      const args = getCallArgs(node);
      if (fn === 'getwd') return '.';
      if ((fn === 'normalizePath' || fn === 'path.expand') && args.length > 0) {
        const pathArg = args.find(a => a.name === 'path')?.value ?? args[0]!.value;
        return evalRString(pathArg, depth + 1);
      }
      if (fn === 'ifelse' || fn === 'if_else') {
        const positional = args.filter(a => !a.name).map(a => a.value);
        const yesNode = args.find(a => a.name === 'yes' || a.name === 'true')?.value ?? positional[1] ?? null;
        const noNode = args.find(a => a.name === 'no' || a.name === 'false')?.value ?? positional[2] ?? null;
        const cVal = evalRString(yesNode, depth + 1);
        const aVal = evalRString(noNode, depth + 1);
        if (cVal !== null && cVal === aVal) return cVal;
        if ((cVal === null && isRootDefault(aVal)) || (aVal === null && isRootDefault(cVal))) return '.';
        return null;
      }
      if (fn === 'Sys.getenv') {
        const positional = args.filter(a => !a.name).map(a => a.value);
        const unsetNode = args.find(a => a.name === 'unset')?.value ?? positional[1] ?? null;
        const fb = evalRString(unsetNode, depth + 1);
        return isRootDefault(fb) ? '.' : null;
      }
      if (!R_PATH_BUILDERS.has(fn)) return null;
      let sep = fn === 'paste0' ? '' : fn === 'paste' ? ' ' : '/';
      const positional: SyntaxNode[] = [];
      for (const a of args) {
        if (a.name === 'sep' || a.name === 'fsep') {
          const s = evalRString(a.value, depth + 1);
          if (s !== null) sep = s;
        } else if (!a.name) {
          positional.push(a.value);
        }
      }
      if (!positional.length) return fn === 'here' ? '.' : null;
      const evaluated = positional.map(p => evalRString(p, depth + 1));
      if (evaluated.some(v => v === null)) return null;
      const parts = evaluated as string[];
      return sep === '/' ? joinSegments(parts, '/') : parts.join(sep);
    }
    return null;
  };

  const walk = (node: SyntaxNode) => {
    if (node.type === 'function_definition' || node.type === 'lambda' || node.type === 'class_definition') {
      const outer = env;
      env = scopedConstants(outer, node);
      const body = node.childForFieldName('body');
      if (body) walk(body);
      env = outer;
      return;
    }
    if (node.type === 'binary_operator') {
      const lhs = node.childForFieldName('lhs');
      const rhs = node.childForFieldName('rhs');
      const opText = node.children.find(c => !c.isNamed)?.text ?? '';
      if (lhs && rhs && ['<-', '<<-', '=', '->', '->>'].includes(opText)) {
        const target = opText.startsWith('-') ? rhs : lhs;
        const valNode = opText.startsWith('-') ? lhs : rhs;
        walk(valNode);
        if (target.type === 'identifier') {
          const folded = evalRString(valNode);
          if (folded !== null && folded.length < 512 && !/[\r\n\t]/.test(folded)) env.set(target.text, folded);
          else env.delete(target.text);
        }
        return;
      }
    }
    if (node.type === 'call') {
      const fn = calleeName(node.childForFieldName('function'));
      const args = getCallArgs(node);
      if (fn && (R_READ_CALLS.has(fn) || R_WRITE_CALLS.has(fn))) {
        const isWrite = R_WRITE_CALLS.has(fn) && !R_READ_CALLS.has(fn);
        const namedKeys = isWrite
          ? new Set(['file', 'filename', 'path', 'sink', 'con', 'description'])
          : new Set(['file', 'input', 'path', 'sources', 'con', 'description']);
        let chosen: SyntaxNode | null = null;
        for (const a of args) {
          if (a.name && namedKeys.has(a.name)) { chosen = a.value; break; }
        }
        if (!chosen && fn !== 'cat' && fn !== 'save') {
          const positional = args.filter(a => !a.name);
          const idx = isWrite && R_SECOND_ARG_SINKS.has(fn) ? 1 : 0;
          chosen = positional[idx]?.value ?? (idx === 1 ? positional[0]?.value ?? null : null);
        }
        const resolved = evalRString(chosen);
        const clean = resolved ? stripLeadingDotSlash(resolved) : '';
        if (clean && clean !== '.' && FILE_PATH_LOOK.test(clean)) {
          (isWrite ? writes : reads).add(clean);
        }
      }
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const ch = node.namedChild(i);
      if (ch) walk(ch);
    }
  };

  walk(root);
  return { reads: [...reads], writes: [...writes] };
}

function analyzePythonAst(root: SyntaxNode): { reads: string[]; writes: string[] } {
  let env = new Map<string, string>();
  const argparseDefaults = new Map<string, string>();
  let parsedArgVars = new Set<string>();
  const reads = new Set<string>();
  const writes = new Set<string>();

  const recordOpen = (target: string, mode: string) => {
    const p = stripLeadingDotSlash(target);
    if (!p || p === '.') return;
    if (/[wax+]/.test(mode)) writes.add(p);
    if (mode.includes('+') || !/[wax]/.test(mode)) reads.add(p);
  };

  const evalPyString = (node: SyntaxNode | null, depth = 0): string | null => {
    if (!node || depth > 8) return null;
    if (node.type === 'identifier') return env.get(node.text) ?? null;
    if (node.type === 'attribute') {
      const obj = node.childForFieldName('object');
      const attr = node.childForFieldName('attribute');
      if (obj?.type === 'identifier' && parsedArgVars.has(obj.text) && attr) {
        return argparseDefaults.get(attr.text) ?? null;
      }
      return null;
    }
    if (node.type === 'parenthesized_expression') {
      for (let i = 0; i < node.namedChildCount; i++) {
        const v = evalPyString(node.namedChild(i), depth + 1);
        if (v !== null) return v;
      }
    }
    if (node.type === 'conditional_expression' && node.namedChildCount >= 3) {
      const cVal = evalPyString(node.namedChild(0), depth + 1);
      const aVal = evalPyString(node.namedChild(2), depth + 1);
      if (cVal !== null && cVal === aVal) return cVal;
      if ((cVal === null && isRootDefault(aVal)) || (aVal === null && isRootDefault(cVal))) return '.';
      return null;
    }
    if (node.type === 'boolean_operator') {
      const op = node.children.find(c => !c.isNamed)?.text ?? '';
      if (op === 'or') {
        const l = evalPyString(node.childForFieldName('left'), depth + 1);
        const r = evalPyString(node.childForFieldName('right'), depth + 1);
        if (l !== null && l.length > 0) return l;
        if (l === null && isRootDefault(r)) return '.';
      }
      return null;
    }
    if (node.type === 'concatenated_string') {
      const parts: string[] = [];
      for (let i = 0; i < node.namedChildCount; i++) {
        const p = evalPyString(node.namedChild(i), depth + 1);
        if (p === null) return null;
        parts.push(p);
      }
      return parts.join('');
    }
    if (node.type === 'string') {
      const parts: string[] = [];
      for (let i = 0; i < node.childCount; i++) {
        const ch = node.child(i);
        if (!ch) continue;
        if (ch.type === 'string_content') parts.push(ch.text);
        else if (ch.type === 'escape_sequence') parts.push(ch.text.replace(/^\\/, ''));
        else if (ch.type === 'interpolation') {
          const expr = ch.childForFieldName('expression') ?? ch.namedChild(0);
          const inner = evalPyString(expr, depth + 1);
          if (inner === null) return null;
          parts.push(inner);
        }
      }
      return parts.join('');
    }
    if (node.type === 'binary_operator') {
      const left = node.childForFieldName('left');
      const right = node.childForFieldName('right');
      const op = node.children.find(c => !c.isNamed)?.text ?? '';
      if (op === '/' || op === '+') {
        const l = evalPyString(left, depth + 1);
        const r = evalPyString(right, depth + 1);
        if (l !== null && r !== null) return op === '/' ? joinSegments([l, r], '/') : l + r;
      }
      return null;
    }
    if (node.type === 'call') {
      const fnNode = node.childForFieldName('function');
      const isMethod = fnNode?.type === 'attribute';
      const receiverNode = isMethod ? fnNode.childForFieldName('object') : null;
      const fnName = fnNode?.type === 'identifier'
        ? fnNode.text
        : isMethod
          ? fnNode.childForFieldName('attribute')?.text ?? null
          : null;
      if (!fnName) return null;
      const argsNode = node.childForFieldName('arguments');
      if (fnName === 'getcwd' || (fnName === 'cwd' && isMethod && receiverNode?.text === 'Path')) return '.';
      if (isMethod && (fnName === 'resolve' || fnName === 'expanduser' || fnName === 'absolute') && receiverNode) {
        return evalPyString(receiverNode, depth + 1);
      }
      if ((fnName === 'getenv' || (fnName === 'get' && isMethod && (receiverNode?.text === 'environ' || receiverNode?.text === 'os.environ'))) && argsNode) {
        let fbNode: SyntaxNode | null = null;
        const pos: SyntaxNode[] = [];
        for (let i = 0; i < argsNode.namedChildCount; i++) {
          const ch = argsNode.namedChild(i);
          if (!ch) continue;
          if (ch.type === 'keyword_argument') {
            if (ch.childForFieldName('name')?.text === 'default') fbNode = ch.childForFieldName('value');
          } else {
            pos.push(ch);
          }
        }
        const fb = evalPyString(fbNode ?? pos[1] ?? null, depth + 1);
        return isRootDefault(fb) ? '.' : null;
      }
      if (!PY_PATH_BUILDERS.has(fnName) || !argsNode) return null;
      const parts: string[] = [];
      for (let i = 0; i < argsNode.namedChildCount; i++) {
        const arg = argsNode.namedChild(i);
        if (!arg || arg.type === 'keyword_argument') continue;
        const v = evalPyString(arg, depth + 1);
        if (v === null) return null;
        parts.push(v);
      }
      return parts.length ? joinSegments(parts, '/') : '.';
    }
    return null;
  };

  const walk = (node: SyntaxNode) => {
    if (node.type === 'function_definition' || node.type === 'lambda' || node.type === 'class_definition') {
      const outer = env;
      const outerParsed = parsedArgVars;
      env = scopedConstants(outer, node);
      parsedArgVars = new Set(outerParsed);
      const parameters = node.childForFieldName('parameters');
      for (const param of parameters?.namedChildren ?? []) {
        const name = param?.type === 'identifier' ? param : param?.childForFieldName('name') ?? param?.namedChild(0);
        if (name) parsedArgVars.delete(name.text);
      }
      const body = node.childForFieldName('body');
      if (body) walk(body);
      env = outer;
      parsedArgVars = outerParsed;
      return;
    }
    if (node.type === 'assignment') {
      const left = node.childForFieldName('left');
      const right = node.childForFieldName('right');
      if (right) walk(right);
      if (left?.type === 'identifier' && right) {
        const rightFn = right.type === 'call' ? right.childForFieldName('function') : null;
        const rightFnName = rightFn?.type === 'attribute' ? rightFn.childForFieldName('attribute')?.text : rightFn?.text;
        if (rightFnName === 'parse_args' || rightFnName === 'parse_known_args') {
          parsedArgVars.add(left.text);
          env.delete(left.text);
          return;
        }
        parsedArgVars.delete(left.text);
        const folded = evalPyString(right);
        if (folded !== null && folded.length < 512 && !/[\r\n\t]/.test(folded)) env.set(left.text, folded);
        else env.delete(left.text);
      }
      return;
    }
    if (node.type === 'call') {
      const fnNode = node.childForFieldName('function');
      const isMethod = fnNode?.type === 'attribute';
      const fnName = fnNode?.type === 'identifier'
        ? fnNode.text
        : isMethod
          ? fnNode.childForFieldName('attribute')?.text ?? null
          : null;
      const receiverNode = isMethod ? fnNode.childForFieldName('object') : null;
      const argsNode = node.childForFieldName('arguments');
      if (fnName && argsNode) {
        const positional: SyntaxNode[] = [];
        const kwargs = new Map<string, SyntaxNode>();
        for (let i = 0; i < argsNode.namedChildCount; i++) {
          const ch = argsNode.namedChild(i);
          if (!ch) continue;
          if (ch.type === 'keyword_argument') {
            const k = ch.childForFieldName('name')?.text;
            const v = ch.childForFieldName('value');
            if (k && v) kwargs.set(k, v);
          } else {
            positional.push(ch);
          }
        }
        if (fnName === 'add_argument') {
          const defVal = evalPyString(kwargs.get('default') ?? null);
          if (isRootDefault(defVal)) {
            let dest = evalPyString(kwargs.get('dest') ?? null);
            if (!dest) {
              for (const p of positional) {
                const flag = evalPyString(p);
                if (flag?.startsWith('--')) { dest = flag.replace(/^--+/, '').replace(/-/g, '_'); break; }
                if (flag && !flag.startsWith('-')) { dest = flag; break; }
              }
            }
            if (dest) argparseDefaults.set(dest, '.');
          }
        } else if (fnName === 'open') {
          const moduleOpenReceivers = new Set(['io', 'builtins', 'codecs', 'gzip', 'bz2', 'lzma', 'smart_open']);
          const pathTarget = isMethod && receiverNode && !moduleOpenReceivers.has(receiverNode.text)
            ? evalPyString(receiverNode)
            : null;
          const cleanTarget = pathTarget ? stripLeadingDotSlash(pathTarget) : '';
          if (cleanTarget && cleanTarget !== '.' && FILE_PATH_LOOK.test(cleanTarget)) {
            const modeNode = kwargs.get('mode') ?? positional[0] ?? null;
            const mode = evalPyString(modeNode) ?? 'r';
            recordOpen(cleanTarget, mode);
          } else {
            const target = kwargs.get('file') ?? kwargs.get('filename') ?? positional[0] ?? null;
            const modeNode = kwargs.get('mode') ?? positional[1] ?? null;
            const mode = evalPyString(modeNode) ?? 'r';
            const resolved = evalPyString(target);
            const clean = resolved ? stripLeadingDotSlash(resolved) : '';
            if (clean && clean !== '.' && FILE_PATH_LOOK.test(clean)) {
              recordOpen(clean, mode);
            }
          }
        } else if (fnName === 'File' && isMethod && receiverNode?.text === 'h5py') {
          const target = kwargs.get('name') ?? positional[0] ?? null;
          const mode = evalPyString(kwargs.get('mode') ?? positional[1] ?? null) ?? 'r';
          const resolved = evalPyString(target);
          const clean = resolved ? stripLeadingDotSlash(resolved) : '';
          if (clean && clean !== '.' && FILE_PATH_LOOK.test(clean)) {
            recordOpen(clean, mode);
          }
        } else if ((fnName === 'read_text' || fnName === 'read_bytes' || fnName === 'write_text' || fnName === 'write_bytes') && receiverNode) {
          const resolved = evalPyString(receiverNode);
          const clean = resolved ? stripLeadingDotSlash(resolved) : '';
          if (clean && clean !== '.' && FILE_PATH_LOOK.test(clean)) {
            (fnName.startsWith('write_') ? writes : reads).add(clean);
          }
        } else if (PY_READ_CALLS.has(fnName) || PY_WRITE_CALLS.has(fnName)) {
          const isWrite = PY_WRITE_CALLS.has(fnName) && !PY_READ_CALLS.has(fnName);
          // Module-level functions like pq.write_table(table, "out.parquet") pass path as 2nd arg;
          // DataFrame methods like df.to_csv("out.csv") or df.write_parquet("out.parquet") pass path as 1st arg.
          const secondArgModuleFns = new Set(['write_table', 'write_to_dataset', 'write_feather']);
          const secondArg = secondArgModuleFns.has(fnName) ||
            (fnName === 'save' && receiverNode?.text === 'torch');
          let target: SyntaxNode | null = null;
          for (const key of ['filepath_or_buffer', 'path_or_buf', 'path', 'file', 'fname', 'source', 'where', 'dest', 'root_path', 'input_file', 'output_file', 'filename']) {
            if (kwargs.has(key)) { target = kwargs.get(key)!; break; }
          }
          if (!target) {
            target = (isWrite && secondArg ? positional[1] ?? positional[0] : positional[0]) ?? null;
          }
          const resolved = evalPyString(target);
          const clean = resolved ? stripLeadingDotSlash(resolved) : '';
          if (clean && clean !== '.' && FILE_PATH_LOOK.test(clean)) {
            (isWrite ? writes : reads).add(clean);
          }
        }
      }
    }
    for (let i = 0; i < node.namedChildCount; i++) {
      const ch = node.namedChild(i);
      if (ch) walk(ch);
    }
  };

  walk(root);
  return { reads: [...reads], writes: [...writes] };
}

export async function parseScriptAstLineage(
  code: string,
  language: AstScriptLanguage,
  project: PathScope,
  store?: WorkGraphSqliteStore | null,
): Promise<ScriptAstLineage> {
  const contentSha256 = crypto.createHash('sha256').update(code, 'utf8').digest('hex');
  // Parser revisions invalidate the disposable cache without changing source identity.
  const cacheKey = crypto.createHash('sha256').update('ast-v4:' + language + ':' + contentSha256).digest('hex');
  if (store) {
    const cached = store.getScriptAst(cacheKey);
    if (cached && cached.language === language) {
      return {
        contentSha256,
        language,
        staticReads: cached.staticReads.map(p => projectPath(p, project)).filter((p): p is string => !!p),
        staticWrites: cached.staticWrites.map(p => projectPath(p, project)).filter((p): p is string => !!p),
      };
    }
  }

  if (language === 'ipynb') {
    const empty = { contentSha256, language, staticReads: [], staticWrites: [] };
    let document;
    try { document = JSON.parse(code); } catch { return empty; }
    const kernel = String(document?.metadata?.kernelspec?.language ?? document?.metadata?.language_info?.name ?? 'python').toLowerCase();
    if (!Array.isArray(document?.cells) || !['python', 'r'].includes(kernel)) return empty;
    const lines: string[] = [];
    for (const c of document.cells) {
      if (c?.cell_type !== 'code') continue;
      const text = Array.isArray(c.source) ? c.source.join('') : c.source;
      if (typeof text === 'string' && !/^\s*%%/.test(text)) lines.push(text);
    }
    const parsed = await parseScriptAstLineage(lines.join('\n'), kernel === 'r' ? 'r' : 'python', project, store);
    return { ...parsed, contentSha256, language };
  }

  if (language === 'r' && /^(?:\x60{3,}|~{3,})/m.test(code)) {
    const blocks = { r: [] as string[], python: [] as string[] };
    let fence = '', engine: 'r' | 'python' | undefined;
    for (const line of code.split(/\r?\n/)) {
      if (fence) {
        if (line.trim() === fence) { fence = ''; engine = undefined; }
        else if (engine) blocks[engine].push(line);
        continue;
      }
      const start = /^(\x60{3,}|~{3,})\s*\{?\s*([\w-]*)/.exec(line);
      if (!start) continue;
      fence = start[1]!;
      const lang = start[2]?.toLowerCase();
      if (lang === 'r' || lang === 'python') engine = lang;
    }
    const chunks = [];
    for (const lang of ['r', 'python'] as const) {
      if (blocks[lang].length) chunks.push(await parseScriptAstLineage(blocks[lang].join('\n'), lang, project, store));
    }
    return { contentSha256, language,
      staticReads: [...new Set(chunks.flatMap(c => c.staticReads))],
      staticWrites: [...new Set(chunks.flatMap(c => c.staticWrites))] };
  }

  let raw: { reads: string[]; writes: string[] };
  if (language === 'sql' || language === 'snakemake' || language === 'nextflow') {
    raw = declaredFiles(code, language);
  } else {
    const syntax = await grammar(language);
    const parser = new Parser();
    try {
      parser.setLanguage(syntax);
      const tree = parser.parse(code);
      if (!tree) return { contentSha256, language, staticReads: [], staticWrites: [] };
      try {
        raw = language === 'r' ? analyzeRAst(tree.rootNode) : language === 'python' ? analyzePythonAst(tree.rootNode) :
          analyzeScript(tree.rootNode, language);
      } finally { tree.delete(); }
    } finally { parser.delete(); }
  }
  const scoped = (files: string[]) => [...new Set(files.map(p => projectPath(p, project)).filter((p): p is string => !!p))];
  const staticReads = scoped(raw.reads), staticWrites = scoped(raw.writes);
  store?.putScriptAst({ contentSha256: cacheKey, language, staticReads, staticWrites, parsedAt: Date.now() });
  return { contentSha256, language, staticReads, staticWrites };
}

export type StaticLiteralValueKind = 'string' | 'number' | 'boolean';

export type StaticLiteralParamEntry =
  | { status: 'literal'; name: string; value: string; raw: string; valueKind: StaticLiteralValueKind; line: number }
  | { status: 'dynamic' | 'reassigned'; name: string; reason: string; line: number };

export interface StaticLiteralParamsResult {
  language: 'r' | 'python';
  parseError: boolean;
  parseErrorReason?: string;
  params: Record<string, StaticLiteralParamEntry>;
}

const MAX_STATIC_LITERAL_LENGTH = 256;

function recordStaticParam(params: Record<string, StaticLiteralParamEntry>, entry: StaticLiteralParamEntry): void {
  if (Object.prototype.hasOwnProperty.call(params, entry.name)) {
    const reason = entry.status === 'dynamic'
      ? entry.reason
      : `Parameter "${entry.name}" is assigned more than once; static single-constant value is indeterminate.`;
    params[entry.name] = { status: 'reassigned', name: entry.name, reason, line: entry.line };
    return;
  }
  params[entry.name] = entry;
}

const markDynamic = (params: Record<string, StaticLiteralParamEntry>, name: string, line: number, reason: string) =>
  recordStaticParam(params, { status: 'dynamic', name, line, reason });

function unwrapParens(node: SyntaxNode | null, maxDepth = 4): SyntaxNode | null {
  let cur = node;
  for (let d = 0; cur && cur.type === 'parenthesized_expression' && cur.namedChildCount === 1 && d < maxDepth; d++) {
    cur = cur.namedChild(0);
  }
  return cur;
}

function parseNumericAstNode(node: SyntaxNode, lang: 'r' | 'python', signPrefix = ''): { value: string; raw: string; valueKind: 'number' } | null {
  const raw = node.text.trim();
  if (lang === 'r' ? /^0[xX]/.test(raw) : /^0[xXoObB]|[jJ]$/.test(raw)) return null;
  const cleaned = signPrefix + (lang === 'r'
    ? (node.type === 'integer' && raw.endsWith('L') ? raw.slice(0, -1) : raw)
    : raw.replace(/_/g, ''));
  return parseExactNumeric(cleaned).kind === 'number' ? { value: cleaned, raw: signPrefix + node.text, valueKind: 'number' } : null;
}

function extractRLiteral(rawNode: SyntaxNode | null): { value: string; raw: string; valueKind: StaticLiteralValueKind } | null {
  const node = unwrapParens(rawNode);
  if (!node) return null;
  if (node.type === 'string') {
    const text = unquoteStringNode(node);
    return text !== null && text.length <= MAX_STATIC_LITERAL_LENGTH && !/[\r\n]/.test(text)
      ? { value: text, raw: node.text, valueKind: 'string' } : null;
  }
  if (node.type === 'true' || node.type === 'false') return { value: node.type, raw: node.text, valueKind: 'boolean' };
  if (node.type === 'integer' || node.type === 'float') return parseNumericAstNode(node, 'r');
  if (node.type === 'unary_operator') {
    const op = node.children.find(c => !c.isNamed)?.text ?? '';
    const rhs = node.childForFieldName('rhs') ?? node.namedChild(0);
    if ((op === '+' || op === '-') && rhs && (rhs.type === 'integer' || rhs.type === 'float')) {
      const parsed = parseNumericAstNode(rhs, 'r', op);
      return parsed ? { ...parsed, raw: node.text } : null;
    }
  }
  return null;
}

function rootTargetIdentifier(node: SyntaxNode | null, lang: 'r' | 'python'): string | null {
  let cur = node;
  for (let depth = 0; cur && depth < 8; depth++) {
    if (cur.type === 'identifier') return cur.text;
    if (lang === 'r') {
      if (cur.type === 'subset' || cur.type === 'subset2') cur = cur.childForFieldName('function') ?? cur.namedChild(0);
      else if (cur.type === 'extract_operator') cur = cur.childForFieldName('lhs') ?? cur.namedChild(0);
      else return null;
    } else {
      if (cur.type === 'subscript') cur = cur.childForFieldName('value');
      else if (cur.type === 'attribute') cur = cur.childForFieldName('object');
      else return null;
    }
  }
  return null;
}

function extractRStaticParams(root: SyntaxNode): Record<string, StaticLiteralParamEntry> {
  const params: Record<string, StaticLiteralParamEntry> = {};
  const walk = (node: SyntaxNode, inNestedScope: boolean): void => {
    const line = node.startPosition.row + 1;
    if (node.type === 'binary_operator') {
      const lhs = node.childForFieldName('lhs'), rhs = node.childForFieldName('rhs');
      const op = node.children.find(c => !c.isNamed)?.text ?? '';
      if (lhs && rhs && ['<-', '<<-', '=', '->', '->>'].includes(op)) {
        const target = op.startsWith('-') ? rhs : lhs, valNode = op.startsWith('-') ? lhs : rhs;
        if (target.type === 'identifier') {
          const name = target.text;
          if (!['<-', '='].includes(op)) {
            markDynamic(params, name, line, `Parameter "${name}" uses scoped or reverse assignment (${op}).`);
          } else if (inNestedScope || node.parent?.type !== 'program') {
            markDynamic(params, name, line, `Parameter "${name}" is assigned inside a branch, loop, or nested scope.`);
          } else {
            const lit = extractRLiteral(valNode);
            if (lit) recordStaticParam(params, { status: 'literal', name, ...lit, line });
            else markDynamic(params, name, line, `Parameter "${name}" is assigned a non-literal expression (${valNode.type}).`);
          }
        } else {
          const mutated = rootTargetIdentifier(target, 'r');
          if (mutated) markDynamic(params, mutated, line, `Parameter "${mutated}" is mutated in place.`);
        }
        walk(valNode, true);
        return;
      }
    }
    if (node.type === 'for_statement') {
      const loopVar = node.childForFieldName('variable');
      if (loopVar?.type === 'identifier') markDynamic(params, loopVar.text, line, `Parameter "${loopVar.text}" is bound as a loop variable.`);
      for (let i = 0; i < node.namedChildCount; i++) { const ch = node.namedChild(i); if (ch && ch !== loopVar) walk(ch, true); }
      return;
    }
    if (node.type === 'call') {
      const fnNode = node.childForFieldName('function'), argsNode = node.childForFieldName('arguments');
      const fnName = fnNode?.type === 'identifier' ? fnNode.text : fnNode?.type === 'namespace_operator' ? fnNode.childForFieldName('rhs')?.text ?? null : null;
      if (fnName === 'assign' && argsNode) {
        const firstArg = argsNode.namedChild(0);
        const val = firstArg?.type === 'argument' ? firstArg.childForFieldName('value') : firstArg;
        const targetName = val?.type === 'string' ? unquoteStringNode(val) : null;
        if (targetName) markDynamic(params, targetName, line, `Parameter "${targetName}" is assigned dynamically via assign().`);
      } else if ((fnName === 'rm' || fnName === 'remove') && argsNode) {
        for (let i = 0; i < argsNode.namedChildCount; i++) {
          const arg = argsNode.namedChild(i);
          const val = arg?.type === 'argument' ? arg.childForFieldName('value') : arg;
          const targetName = val?.type === 'identifier' ? val.text : val?.type === 'string' ? unquoteStringNode(val) : null;
          if (targetName) markDynamic(params, targetName, line, `Parameter "${targetName}" is removed via ${fnName}().`);
        }
      }
      for (let i = 0; i < node.namedChildCount; i++) { const ch = node.namedChild(i); if (ch) walk(ch, true); }
      return;
    }
    const nextNested = inNestedScope || node.type !== 'program';
    for (let i = 0; i < node.namedChildCount; i++) { const ch = node.namedChild(i); if (ch) walk(ch, nextNested); }
  };
  walk(root, false);
  return params;
}

function extractPythonLiteral(rawNode: SyntaxNode | null): { value: string; raw: string; valueKind: StaticLiteralValueKind; dynamicReason?: never } | { dynamicReason: string } | null {
  const node = unwrapParens(rawNode);
  if (!node) return null;
  if (node.type === 'string') {
    let startPrefix = '';
    const parts: string[] = [];
    for (let i = 0; i < node.childCount; i++) {
      const ch = node.child(i);
      if (!ch) continue;
      if (ch.type === 'interpolation') return { dynamicReason: 'uses an interpolated f-string' };
      if (ch.type === 'string_start') startPrefix = ch.text;
      else if (ch.type === 'string_content') parts.push(ch.text);
      else if (ch.type === 'escape_sequence') {
        parts.push(/[rR]/.test(startPrefix) ? ch.text : ch.text === '\\n' ? '\n' : ch.text === '\\t' ? '\t' : ch.text === '\\\\' ? '\\' : ch.text.replace(/^\\/, ''));
      }
    }
    const prefixLetters = startPrefix.replace(/["']/g, '');
    if (/[fF]/.test(prefixLetters)) return { dynamicReason: 'uses an f-string literal' };
    if (/[bB]/.test(prefixLetters)) return { dynamicReason: 'uses a bytes literal' };
    const value = parts.join('');
    return value.length <= MAX_STATIC_LITERAL_LENGTH && !/[\r\n]/.test(value) ? { value, raw: node.text, valueKind: 'string' } : null;
  }
  if (node.type === 'true' || node.type === 'false') return { value: node.type, raw: node.text, valueKind: 'boolean' };
  if (node.type === 'integer' || node.type === 'float') return parseNumericAstNode(node, 'python');
  if (node.type === 'unary_operator') {
    const op = node.children.find(c => !c.isNamed)?.text ?? '';
    const operand = node.childForFieldName('argument') ?? node.namedChild(0);
    if ((op === '+' || op === '-') && operand && (operand.type === 'integer' || operand.type === 'float')) {
      const parsed = parseNumericAstNode(operand, 'python', op);
      return parsed ? { ...parsed, raw: node.text } : null;
    }
  }
  return null;
}

function collectPythonPatternIds(node: SyntaxNode | null, out: string[]): void {
  if (!node) return;
  if (node.type === 'identifier') { out.push(node.text); return; }
  if (node.type === 'subscript' || node.type === 'attribute') {
    const rootId = rootTargetIdentifier(node, 'python');
    if (rootId) out.push(rootId);
    return;
  }
  for (let i = 0; i < node.namedChildCount; i++) collectPythonPatternIds(node.namedChild(i), out);
}

function extractPythonStaticParams(root: SyntaxNode): Record<string, StaticLiteralParamEntry> {
  const params: Record<string, StaticLiteralParamEntry> = {};
  const walk = (node: SyntaxNode, inNestedScope: boolean): void => {
    const line = node.startPosition.row + 1;
    if (node.type === 'assignment') {
      const left = node.childForFieldName('left'), right = node.childForFieldName('right');
      if (!right) return;
      const isTopLevel = !inNestedScope && node.parent?.type === 'expression_statement' && node.parent.parent?.type === 'module';
      if (left?.type === 'identifier') {
        const name = left.text;
        if (right.type === 'assignment') {
          markDynamic(params, name, line, `Parameter "${name}" uses a chained assignment.`);
          walk(right, true);
          return;
        }
        if (!isTopLevel) {
          markDynamic(params, name, line, `Parameter "${name}" is assigned inside a branch, loop, or nested scope.`);
        } else {
          const lit = extractPythonLiteral(right);
          if (lit && !('dynamicReason' in lit)) recordStaticParam(params, { status: 'literal', name, ...lit, line });
          else markDynamic(params, name, line, `Parameter "${name}" ${lit && 'dynamicReason' in lit ? lit.dynamicReason : `is assigned a non-literal expression (${right.type})`}.`);
        }
      } else if (left) {
        if (left.type === 'subscript' || left.type === 'attribute') {
          const mutated = rootTargetIdentifier(left, 'python');
          if (mutated) markDynamic(params, mutated, line, `Parameter "${mutated}" is mutated in place.`);
        } else {
          const ids: string[] = [];
          collectPythonPatternIds(left, ids);
          for (const id of ids) markDynamic(params, id, line, `Parameter "${id}" is assigned via unpacking.`);
        }
      }
      walk(right, true);
      return;
    }
    if (node.type === 'augmented_assignment') {
      const target = rootTargetIdentifier(node.childForFieldName('left'), 'python');
      const op = node.children.find(c => !c.isNamed)?.text ?? '+=';
      if (target) markDynamic(params, target, line, `Parameter "${target}" is mutated via augmented assignment (${op}).`);
      const right = node.childForFieldName('right');
      if (right) walk(right, true);
      return;
    }
    if (node.type === 'named_expression') {
      const nameNode = node.childForFieldName('name'), valNode = node.childForFieldName('value');
      if (nameNode?.type === 'identifier') markDynamic(params, nameNode.text, line, `Parameter "${nameNode.text}" is assigned via walrus expression (:=).`);
      if (valNode) walk(valNode, true);
      return;
    }
    if (node.type === 'delete_statement') {
      const ids: string[] = [];
      for (let i = 0; i < node.namedChildCount; i++) collectPythonPatternIds(node.namedChild(i), ids);
      for (const id of ids) markDynamic(params, id, line, `Parameter "${id}" is deleted via del.`);
      return;
    }
    if (node.type === 'for_statement') {
      const left = node.childForFieldName('left'), ids: string[] = [];
      collectPythonPatternIds(left, ids);
      for (const id of ids) markDynamic(params, id, line, `Parameter "${id}" is bound as a loop variable.`);
      for (let i = 0; i < node.namedChildCount; i++) { const ch = node.namedChild(i); if (ch && ch !== left) walk(ch, true); }
      return;
    }
    const nextNested = inNestedScope || (node.type !== 'module' && node.type !== 'expression_statement');
    for (let i = 0; i < node.namedChildCount; i++) { const ch = node.namedChild(i); if (ch) walk(ch, nextNested); }
  };
  walk(root, false);
  return params;
}

// Extract bounded top-level single-constant literal parameter assignments from R or Python
// source code. Dynamic computations, nested/branch/loop assignments, reassignments, mutations,
// and syntax errors are reported honestly instead of guessing a runtime value.
export async function extractStaticLiteralParams(
  source: string,
  language: 'r' | 'python',
): Promise<StaticLiteralParamsResult> {
  const syntax = await grammar(language);
  const parser = new Parser();
  try {
    parser.setLanguage(syntax);
    const tree = parser.parse(source);
    if (!tree) return { language, parseError: true, parseErrorReason: 'Failed to parse script AST.', params: {} };
    try {
      if (tree.rootNode.hasError) {
        return { language, parseError: true, parseErrorReason: 'Script contains syntax errors; static parameter extraction aborted.', params: {} };
      }
      return {
        language,
        parseError: false,
        params: language === 'r' ? extractRStaticParams(tree.rootNode) : extractPythonStaticParams(tree.rootNode),
      };
    } finally { tree.delete(); }
  } finally { parser.delete(); }
}

// A single top-level literal is a declaration only. Reject nested assignments,
// overrides, dynamic expressions and incomplete syntax instead of guessing a value.
export async function declaredRFilter(code: string): Promise<string | null> {
  const extracted = await extractStaticLiteralParams(code, 'r');
  if (extracted.parseError) return null;
  const entry = extracted.params.filter;
  if (!entry || entry.status !== 'literal' || entry.valueKind !== 'string') return null;
  return /^[\w.-]{1,64}$/.test(entry.value) ? entry.value : null;
}

export async function parseProjectScriptFile(
  absPath: string,
  relPath: string,
  project: PathScope,
  store?: WorkGraphSqliteStore | null,
  maxBytes = 512 * 1024,
): Promise<ScriptAstLineage | null> {
  const language = detectScriptLanguage(relPath);
  if (!language) return null;
  try {
    const st = await fs.promises.lstat(absPath);
    if (!st.isFile() || st.size > maxBytes) return null;
    const code = await fs.promises.readFile(absPath, 'utf8');
    return await parseScriptAstLineage(code, language, project, store);
  } catch {
    return null;
  }
}
