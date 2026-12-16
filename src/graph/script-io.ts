import type { Node } from 'web-tree-sitter';

// Keep only literal project file candidates. The caller applies projectPath,
// including mount and traversal checks, before caching any of these.
class Paths {
  reads = new Set<string>();
  writes = new Set<string>();
  add(kind: 'reads' | 'writes', file?: string) {
    if (!file || file.length > 4096 || /[\0\r\n$*?{}<>|\x60%]|^[~-]|:\/\//.test(file)) return;
    const norm = file.replace(/^(?:\.\/)+/, '');
    if (norm && norm !== '.' && this[kind].size < 4096) this[kind].add(norm);
  }
  result() { return { reads: [...this.reads], writes: [...this.writes] }; }
}
const field = (n: Node, key: string) => n.childForFieldName(key);
const children = (n: Node | null) => n?.namedChildren.filter((c): c is Node => !!c && c.type !== 'comment') ?? [];
const isRootDefault = (v?: string) => v !== undefined && /^(?:\.\/?|\s*)$/.test(v);

export function analyzeScript(root: Node, language: 'bash' | 'make' | 'javascript' | 'typescript') {
  const io = new Paths();
  const vars = new Map<string, string>(), phony = new Set<string>();
  // Do not follow command substitution or dynamic expressions. Avoid carrying
  // local or conditional assignments out of their lexical scope, except CLI/env
  // workspace-root fallbacks that default to "." (current working directory).
  function literal(n: Node | null, depth = 0): string | undefined {
    if (!n || depth > 12 || n.endIndex - n.startIndex > 4096) return;
    const s = n.text;
    if (n.type === 'identifier') return vars.get(s);
    if (n.type === 'parenthesized_expression') {
      const inner = children(n)[0] ?? null;
      return literal(inner, depth + 1);
    }
    if (n.type === 'ternary_expression') {
      const c = literal(field(n, 'consequence'), depth + 1);
      const a = literal(field(n, 'alternative'), depth + 1);
      if (c !== undefined && c === a) return c;
      if ((c === undefined && isRootDefault(a)) || (a === undefined && isRootDefault(c))) return '.';
      return;
    }
    if (n.type === 'call_expression' && /^process\.cwd$/.test(field(n, 'function')?.text ?? '')) {
      return '.';
    }
    if (n.type === 'call_expression' && /^(?:path\.)?(?:join|resolve)$/.test(field(n, 'function')?.text ?? '')) {
      const parts = children(field(n, 'arguments')).map(arg => literal(arg, depth + 1));
      if (parts.length && parts.every(p => p !== undefined)) {
        const cleaned = (parts as string[])
          .map((p, idx) => (idx === 0 ? p.replace(/^(?:\.\/)+|\/+$/g, '') : p.replace(/^(?:\.\/)+|^\/+|\/+$/g, '')))
          .filter(p => Boolean(p) && p !== '.');
        return cleaned.length ? cleaned.join('/') : '.';
      }
    }
    if (n.type === 'binary_expression') {
      const op = field(n, 'operator')?.text;
      if (op === '+') {
        const a = literal(field(n, 'left'), depth + 1), b = literal(field(n, 'right'), depth + 1);
        if (a !== undefined && b !== undefined && a.length + b.length <= 4096) return a + b;
      } else if (op === '||' || op === '??') {
        const a = literal(field(n, 'left'), depth + 1), b = literal(field(n, 'right'), depth + 1);
        if (a !== undefined && a.length > 0) return a;
        if (a === undefined && isRootDefault(b)) return '.';
      }
    }
    if (language === 'make' || language === 'bash') {
      if (/[\x60\\]/.test(s) || n.type === 'command_substitution') return;
      if (s.startsWith("'") && s.endsWith("'")) return s.slice(1,-1);
      const bare = s.startsWith('"') && s.endsWith('"') ? s.slice(1,-1) : s;
      if (/['"]/.test(bare)) return;
      return bare.replace(
        language === 'make' ? /\$\((\w+)\)/g : /\$\{(\w+):-([^}$`"'\\]*)\}|\$\{(\w+)\}|\$(\w+)/g,
        (all, dName, dFallback, a, b) => {
          if (dName !== undefined) {
            return vars.get(dName) ?? (isRootDefault(dFallback) ? '.' : all);
          }
          return vars.get(a ?? b) ?? all;
        },
      );
    }
    if (n.type === 'string' && !s.includes('\\')) return s.slice(1,-1);
    if (n.type === 'template_string' && !s.includes('\\')) return s.slice(1,-1).replace(/\$\{(\w+)\}/g, (all, name) => vars.get(name) ?? all);
  }
  function visit(n: Node, depth = 0) {
    if (depth > 96 || n.isError || n.isMissing) return;
    if (n.type === 'variable_declarator' || n.type === 'variable_assignment') {
      const name = field(n,'name')?.text, value = literal(field(n,'value'));
      const top = n.parent?.type === 'program' || n.parent?.type === 'makefile' ||
        (n.parent?.type === 'lexical_declaration' && n.parent.parent?.type === 'program');
      if (name) {
        if (top && value && value.length <= 4096) vars.set(name,value);
        else vars.delete(name);
      }
    }
    if (n.type === 'assignment_expression') vars.delete(field(n,'left')?.text ?? '');
    if (language === 'make' && n.type === 'rule') {
      const targets = children(children(n).find(c => c.type === 'targets') ?? null).map(c => literal(c));
      const inputs = children(field(n,'normal')).flatMap(c => literal(c)?.split(/\s+/) ?? []);
      if (targets.includes('.PHONY')) { for (const value of inputs) phony.add(value); return; }
      for (const value of targets) if (value && !phony.has(value) && !/^\.[A-Z]+$/.test(value)) io.add('writes', value);
      for (const value of inputs) io.add('reads', value);
    }
    if (language === 'bash') {
      if (n.type === 'file_redirect') {
        const op = n.text.match(/^\d*(>>?|<)/)?.[1];
        if (op) io.add(op === '<' ? 'reads' : 'writes', literal(field(n, 'destination')));
      }
      if (n.type === 'command') {
        const command = field(n, 'name')?.text.split('/').pop() ?? '';
        const args = n.childrenForFieldName('argument').map(arg => literal(arg));
        if (/^(cp|mv|install)$/.test(command) && args.length > 1) {
          io.add('writes', args.pop());
          for (const arg of args) io.add('reads', arg);
        } else if (/^(tee|touch)$/.test(command)) {
          for (const arg of args) io.add('writes', arg);
        } else if (/^(cat|head|tail|wc|sort|uniq|cut|paste|grep|awk|sed|gzip|zcat|source)$/.test(command)) {
          let pattern = /^(grep|awk|sed)$/.test(command);
          for (let i = 0; i < args.length; i++) {
            const value = args[i];
            if (value === '-o' && command === 'sort') { io.add('writes', args[++i]); continue; }
            if (value && /^-(?:n|c|d|k|F|f|t|e)$/.test(value)) { i++; continue; }
            if (value?.startsWith('-')) continue;
            if (pattern) { pattern = false; continue; }
            io.add('reads', value);
          }
        }
      }
    }
    if (language === 'javascript' || language === 'typescript') {
      if (/^(?:function|arrow_function|method_definition)/.test(n.type)) {
        const params = field(n, 'parameters') ?? field(n, 'parameter');
        for (const name of params?.text.match(/[a-zA-Z_]\w*/g) ?? []) vars.delete(name);
      }
      if (n.type === 'call_expression') {
        const fn = field(n,'function')?.text ?? '';
        const op = /^(?:(?:fs(?:\.promises)?|fsp)\.)?(\w+?)(?:Sync)?$/.exec(fn)?.[1];
        const args = children(field(n,'arguments'));
        if (op && args.length) {
          if (/^(readFile|createReadStream|copyFile|rename|cp)$/.test(op)) io.add('reads',literal(args[0]!));
          if (/^(writeFile|appendFile|createWriteStream)$/.test(op)) io.add('writes',literal(args[0]!));
          if (/^(copyFile|rename|cp)$/.test(op) && args[1]) io.add('writes',literal(args[1]));
        }
      }
    }
    for (const ch of children(n)) visit(ch, depth+1);
  }
  visit(root);
  return io.result();
}

// Only the file-bearing declarations of these DSLs. Mask comments, quoted
// script bodies and computed names before interpreting input/output sections.
type Token = { text: string; value?: string };
function tokens(code: string, language: string) {
  const result: Token[] = [];
  for (let i = 0; i < code.length;) {
    const c = code[i]!, pair = code.slice(i,i+2);
    if (language === 'sql' ? pair === '--' : language === 'nextflow' ? pair === '//' : c === '#') {
      const end = code.indexOf('\n', i); i = end < 0 ? code.length : end; continue;
    }
    if (pair === '/*') {
      const end = code.indexOf('*/', i+2); i = end < 0 ? code.length : end+2; continue;
    }
    if (c === '"' || c === "'") {
      const quote = language !== 'sql' && code.slice(i,i+3) === c.repeat(3) ? c.repeat(3) : c;
      const start = i += quote.length;
      let escaped = false;
      while (i < code.length && !code.startsWith(quote,i)) {
        if (code[i] === '\\') { escaped = true; i++; }
        i++;
      }
      if (i >= code.length) break;
      const value = code.slice(start,i);
      result.push({ text: 'literal', ...(quote.length === 1 && !escaped ? { value } : {}) });
      i += quote.length; continue;
    }
    if (/\w/.test(c)) {
      const start = i++;
      while (i < code.length && /\w/.test(code[i]!)) i++;
      result.push({ text: code.slice(start, i).toLowerCase() });
    } else {
      if (c === '\n' || !/\s/.test(c)) result.push({ text: c });
      i++;
    }
  }
  return result;
}
export function declaredFiles(code: string, language: 'sql' | 'snakemake' | 'nextflow') {
  const io = new Paths(), all = tokens(code, language);
  const t = language === 'sql' ? all.filter(v => v.text !== '\n') : all;
  let section: 'reads' | 'writes' | undefined, copy = false, depth = 0;
  for (let i = 0; i < t.length; i++) {
    const word = t[i]!.text, next = t[i+1], prev = t[i-1]?.text;
    if (language === 'sql') {
      if (word === ';') { copy = false; depth = 0; }
      if (word === '(') depth++;
      if (word === ')') depth--;
      if (!depth && word === 'copy') copy = true;
      if (!depth && copy && (word === 'from' || word === 'to')) io.add(word === 'from' ? 'reads' : 'writes', next?.value);
      if (next?.text === '(' && /^(?:read_(?:csv|json|parquet|text|blob|ndjson)(?:_auto)?|parquet_scan|csv_scan)$/.test(word)) io.add('reads', t[i+2]?.value);
      if ((word === 'from' || word === 'join') && next?.value?.includes('.')) io.add('reads',next.value);
      if (word === 'outfile' && prev === 'into') io.add('writes',next?.value);
      continue;
    }
    if (word === '}' || word === 'rule' || word === 'process') section = undefined;
    if (next?.text === ':' && (!prev || prev === '\n')) {
      section = word === 'input' ? 'reads' : word === 'output' ? 'writes' : undefined;
      continue;
    }
    if (language === 'nextflow') {
      if (/^(frompath|fromfilepairs|file)$/.test(word) && next?.text === '(') io.add('reads', t[i+2]?.value);
      if (section && (word === 'path' || word === 'file')) io.add(section, next?.text === '(' ? t[i+2]?.value : next?.value);
    } else if (section && t[i]!.value && prev && [':','\n','=',',','['].includes(prev) &&
               (!next || [',','\n',']'].includes(next.text))) io.add(section, t[i]!.value);
  }
  return io.result();
}
