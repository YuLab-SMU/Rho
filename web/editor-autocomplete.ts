import { uiText } from './i18n/messages.js';
// Code editor autocompletion and editing ergonomics (bracket matching, auto-closing brackets,
// smart indentation, in-file symbols, project file paths, language vocabulary, and optional
// read-only live kernel.complete). Never starts a kernel session and stays strictly IME-safe.
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { createImeGuard } from './platform.js';

export interface KernelCompleteResult {
  from: number;
  items: ReadonlyArray<{ label: string; type: string }>;
}

export interface EditorAutocompleteOptions {
  language: 'r' | 'python' | 'markdown' | null;
  completeKernel?: (line: string) => Promise<KernelCompleteResult | null>;
  projectFiles?: () => ReadonlyArray<{ path: string }>;
}

const KERNEL_TIMEOUT_MS = 350;
const MIN_AUTO_CHARS = 2;
const MAX_OPTIONS = 80;

const KIND_DETAIL: Record<string, string> = {
  get variable() { return uiText("value"); },
  get function() { return uiText("function"); },
  get property() { return uiText("part"); },
  get argument() { return uiText("argument"); },
  get keyword() { return uiText("keyword"); },
  get file() { return uiText("File"); },
  get package() { return uiText("package"); },
  get constant() { return uiText("constant"); },
  get class() { return uiText("class"); },
  get module() { return uiText("module"); },
  get local() { return uiText("in file"); },
};

const R_KEYWORDS = [
  'function', 'if', 'else', 'for', 'while', 'repeat', 'in', 'next', 'break', 'return',
  'TRUE', 'FALSE', 'NULL', 'NA', 'NaN', 'Inf', 'NA_integer_', 'NA_real_', 'NA_character_', 'NA_complex_',
];

const R_FUNCTIONS = [
  // Packages & workspace I/O
  'library', 'require', 'requireNamespace', 'install.packages', 'source', 'sessionInfo',
  'read.csv', 'read.csv2', 'read.table', 'read.delim', 'readRDS', 'readLines',
  'write.csv', 'write.table', 'saveRDS', 'writeLines', 'load', 'save',
  'file.path', 'file.exists', 'list.files', 'dir.create', 'dirname', 'basename', 'getwd', 'setwd',
  'cat', 'print', 'message', 'warning', 'stop', 'stopifnot', 'sprintf', 'paste', 'paste0', 'format',
  // Data structures & transforms
  'data.frame', 'list', 'vector', 'matrix', 'array', 'factor', 'ordered', 'c', 'seq', 'seq_len', 'seq_along', 'rep',
  'length', 'nrow', 'ncol', 'dim', 'names', 'colnames', 'rownames', 'dimnames', 'attributes',
  'str', 'summary', 'head', 'tail', 'View', 'class', 'typeof', 'mode', 'inherits',
  'is.na', 'is.null', 'is.finite', 'is.infinite', 'is.nan', 'is.numeric', 'is.integer', 'is.character', 'is.logical', 'is.factor', 'is.data.frame', 'is.list',
  'as.numeric', 'as.integer', 'as.character', 'as.logical', 'as.factor', 'as.Date', 'as.POSIXct', 'as.data.frame', 'as.matrix', 'as.list',
  'complete.cases', 'na.omit', 'na.exclude', 'which', 'which.max', 'which.min', 'any', 'all', 'match', 'unique', 'duplicated', 'table', 'prop.table',
  'subset', 'transform', 'with', 'within', 'merge', 'rbind', 'cbind', 'do.call', 'order', 'sort', 'rank', 'rev', 'unname', 'setNames', 'ifelse', 'switch',
  'grep', 'grepl', 'sub', 'gsub', 'regexpr', 'strsplit', 'substr', 'nchar', 'tolower', 'toupper', 'trimws', 'startsWith', 'endsWith',
  // Aggregation, apply & statistics
  'aggregate', 'ave', 'by', 'split', 'apply', 'lapply', 'sapply', 'vapply', 'tapply', 'mapply', 'Map', 'Reduce', 'Filter',
  'mean', 'median', 'sd', 'var', 'mad', 'sum', 'prod', 'min', 'max', 'range', 'quantile', 'IQR', 'cor', 'cov', 'scale',
  'rowSums', 'colSums', 'rowMeans', 'colMeans', 'cumsum', 'diff', 'round', 'signif', 'floor', 'ceiling', 'trunc', 'abs', 'sqrt', 'log', 'log2', 'log10', 'exp',
  'lm', 'glm', 'aov', 'anova', 't.test', 'wilcox.test', 'chisq.test', 'fisher.test', 'cor.test', 'ks.test', 'shapiro.test', 'p.adjust',
  'predict', 'residuals', 'coef', 'fitted', 'confint', 'model.matrix', 'formula', 'as.formula', 'update',
  'rnorm', 'runif', 'rpois', 'rbinom', 'dnorm', 'pnorm', 'qnorm', 'sample', 'set.seed', 'density', 'hist', 'ecdf',
  // Base graphics & devices
  'plot', 'barplot', 'boxplot', 'points', 'lines', 'abline', 'segments', 'polygon', 'text', 'mtext', 'legend', 'title', 'axis', 'grid', 'par', 'layout',
  'png', 'pdf', 'svg', 'jpeg', 'tiff', 'dev.off', 'dev.new', 'rgb', 'hcl.colors', 'colorRampPalette',
  // Tidyverse & common scientific R
  'ggplot', 'aes', 'geom_point', 'geom_line', 'geom_bar', 'geom_col', 'geom_boxplot', 'geom_violin', 'geom_histogram', 'geom_density', 'geom_smooth', 'geom_text', 'geom_hline', 'geom_vline',
  'facet_wrap', 'facet_grid', 'scale_x_continuous', 'scale_y_continuous', 'scale_color_manual', 'scale_fill_manual', 'coord_flip',
  'theme_minimal', 'theme_bw', 'theme_classic', 'theme', 'labs', 'xlab', 'ylab', 'ggtitle', 'ggsave',
  'tibble', 'as_tibble', 'glimpse', 'filter', 'select', 'mutate', 'transmute', 'summarise', 'summarize', 'group_by', 'ungroup',
  'arrange', 'desc', 'left_join', 'right_join', 'inner_join', 'full_join', 'anti_join', 'semi_join',
  'pivot_longer', 'pivot_wider', 'separate', 'unite', 'drop_na', 'replace_na', 'bind_rows', 'bind_cols',
  'read_csv', 'read_tsv', 'write_csv', 'write_tsv', 'pull', 'rename', 'relocate', 'distinct', 'count', 'add_count', 'slice', 'slice_head', 'slice_max', 'across', 'where', 'case_when', 'coalesce', 'if_else',
  'fread', 'fwrite', 'data.table', 'setDT', 'as.data.table',
];

const R_PACKAGES = [
  'datasets', 'stats', 'utils', 'graphics', 'grDevices', 'methods', 'base',
  'dplyr', 'tidyr', 'ggplot2', 'readr', 'tibble', 'purrr', 'stringr', 'forcats', 'lubridate', 'tidyverse',
  'data.table', 'Matrix', 'MASS', 'survival', 'lme4', 'nlme', 'mgcv', 'patchwork', 'scales', 'viridis',
  'BiocManager', 'DESeq2', 'edgeR', 'limma', 'Seurat', 'SingleCellExperiment', 'SummarizedExperiment', 'clusterProfiler',
];

const R_BUILTIN_DATASETS = [
  'airquality', 'iris', 'mtcars', 'ToothGrowth', 'ChickWeight', 'CO2', 'PlantGrowth', 'cars', 'faithful', 'trees', 'USArrests', 'Orange', 'ChickWeight',
];

const PYTHON_KEYWORDS = [
  'import', 'from', 'as', 'def', 'class', 'return', 'yield', 'if', 'elif', 'else', 'for', 'while',
  'break', 'continue', 'try', 'except', 'finally', 'raise', 'with', 'lambda', 'pass', 'assert',
  'async', 'await', 'True', 'False', 'None', 'and', 'or', 'not', 'in', 'is', 'global', 'nonlocal', 'del', 'match', 'case',
];

const PYTHON_BUILTINS = [
  'print', 'len', 'range', 'enumerate', 'zip', 'map', 'filter', 'sorted', 'reversed', 'sum', 'min', 'max', 'abs', 'round', 'pow', 'divmod',
  'open', 'isinstance', 'issubclass', 'type', 'hasattr', 'getattr', 'setattr', 'callable', 'id', 'hash', 'repr', 'str', 'int', 'float', 'bool', 'bytes',
  'dict', 'list', 'set', 'frozenset', 'tuple', 'object', 'super', 'property', 'staticmethod', 'classmethod', 'any', 'all', 'next', 'iter',
  'ValueError', 'TypeError', 'KeyError', 'IndexError', 'RuntimeError', 'FileNotFoundError', 'OSError', 'Exception',
  'Path', 'pathlib', 'os', 'sys', 'json', 'csv', 'math', 'statistics', 're', 'datetime', 'collections', 'itertools', 'functools', 'dataclasses', 'typing', 'subprocess', 'argparse', 'logging',
  'numpy', 'pandas', 'scipy', 'matplotlib', 'seaborn', 'sklearn', 'statsmodels', 'torch', 'anndata', 'scanpy',
  'read_csv', 'read_table', 'read_parquet', 'read_excel', 'to_csv', 'DataFrame', 'Series', 'array', 'arange', 'linspace', 'zeros', 'ones', 'mean', 'median', 'std', 'subplots', 'figure', 'savefig',
];

const PYTHON_MEMBER_HINTS = [
  'head', 'tail', 'describe', 'info', 'shape', 'columns', 'index', 'dtypes', 'values', 'copy',
  'groupby', 'agg', 'aggregate', 'mean', 'median', 'std', 'var', 'sum', 'count', 'min', 'max', 'quantile',
  'dropna', 'fillna', 'isna', 'notna', 'drop', 'rename', 'assign', 'query', 'filter', 'sort_values', 'sort_index', 'reset_index', 'set_index',
  'merge', 'join', 'concat', 'pivot', 'pivot_table', 'melt', 'apply', 'map', 'value_counts', 'unique', 'nunique', 'duplicated', 'drop_duplicates',
  'loc', 'iloc', 'to_csv', 'to_parquet', 'to_json', 'to_dict', 'to_numpy', 'plot',
  'open', 'read_text', 'write_text', 'exists', 'is_file', 'is_dir', 'mkdir', 'glob', 'rglob', 'parent', 'name', 'stem', 'suffix', 'resolve',
  'append', 'extend', 'items', 'keys', 'get', 'pop', 'update', 'strip', 'split', 'join', 'replace', 'format', 'startswith', 'endswith', 'lower', 'upper',
  'set_xlabel', 'set_ylabel', 'set_title', 'legend', 'tight_layout', 'savefig', 'show',
];

const R_STATIC_COMPLETIONS: Completion[] = [
  ...R_KEYWORDS.map(label => ({ label, type: 'keyword', get detail() { return uiText("keyword"); }, boost: 0 })),
  ...R_FUNCTIONS.map(label => ({ label, type: 'function', get detail() { return uiText("function"); }, boost: 1 })),
  ...R_PACKAGES.map(label => ({ label, type: 'namespace', get detail() { return uiText("package"); }, boost: 0 })),
];

const PYTHON_STATIC_COMPLETIONS: Completion[] = [
  ...PYTHON_KEYWORDS.map(label => ({ label, type: 'keyword', get detail() { return uiText("keyword"); }, boost: 0 })),
  ...PYTHON_BUILTINS.map(label => ({ label, type: 'function', get detail() { return uiText("builtin"); }, boost: 1 })),
];

function extractDocumentIdentifiers(docText: string, language: 'r' | 'python' | 'markdown' | null, excludeWord: string, cursorPos: number): string[] {
  const re = language === 'r' ? /\b[A-Za-z_][A-Za-z0-9_.]*\b/g : /\b[A-Za-z_][A-Za-z0-9_]*\b/g;
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(docText)) !== null) {
    const word = m[0];
    if (word.length < 2) continue;
    // Skip the exact token being typed at the cursor so typing `lib` doesn't suggest `lib`.
    if (m.index <= cursorPos && cursorPos <= m.index + word.length && word === excludeWord) continue;
    if (seen.has(word)) continue;
    seen.add(word);
    out.push(word);
    if (out.length >= 250) break;
  }
  return out;
}

function extractRMembHints(docText: string, objectName: string): string[] {
  const seen = new Set<string>();
  const add = (s: string) => { if (s && s.length >= 1 && !seen.has(s)) seen.add(s); };
  // 1. Explicit `objectName$col` or `anything$col` occurrences in the script
  const direct = new RegExp(`\\b${objectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\$([A-Za-z_.][A-Za-z0-9_.]*)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = direct.exec(docText)) !== null) add(m[1]!);
  // 2. Named columns inside `data.frame(col = ...)` / `tibble(col = ...)` / `list(col = ...)`
  const ctor = /\b(?:data\.frame|tibble|data\.table|list)\s*\(([\s\S]*?)\)/g;
  while ((m = ctor.exec(docText)) !== null) {
    const argRe = /(?:^|[,\n(])\s*([A-Za-z_.][A-Za-z0-9_.]*)\s*=(?!=)/g;
    let a: RegExpExecArray | null;
    while ((a = argRe.exec(m[1]!)) !== null) add(a[1]!);
  }
  // 3. Any `$col` in the file as secondary hint
  const anyDollar = /\$(\b[A-Za-z_.][A-Za-z0-9_.]*)/g;
  while ((m = anyDollar.exec(docText)) !== null) add(m[1]!);
  return [...seen];
}

function extractPythonMemberHints(docText: string, objectName: string): string[] {
  const seen = new Set<string>();
  const direct = new RegExp(`\\b${objectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.([A-Za-z_][A-Za-z0-9_]*)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = direct.exec(docText)) !== null) seen.add(m[1]!);
  for (const h of PYTHON_MEMBER_HINTS) seen.add(h);
  return [...seen];
}

async function queryKernelBounded(
  fn: NonNullable<EditorAutocompleteOptions['completeKernel']>,
  line: string,
): Promise<KernelCompleteResult | null> {
  try {
    return await Promise.race([
      fn(line).catch(() => null),
      new Promise<null>(resolve => setTimeout(() => resolve(null), KERNEL_TIMEOUT_MS)),
    ]);
  } catch {
    return null;
  }
}

export function createEditorCompletionSource(options: EditorAutocompleteOptions) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (context.view?.composing) return null;
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const lang = options.language;
    const isR = lang === 'r';
    const isPy = lang === 'python';

    // 1. String-literal completion: project file paths (and live kernel column quotes if running)
    const quoteMatch = before.match(/(["'])([^"'\\\n]*)$/);
    if (quoteMatch) {
      const prefix = quoteMatch[2]!;
      const from = context.pos - prefix.length;
      const likelyPath = prefix.length >= 1 || /\b(?:read|write|source|open|load|save|png|pdf|svg|file|Path|fread|fwrite|ggsave)[A-Za-z0-9_.]*\s*\(\s*$/i.test(before.slice(0, before.length - quoteMatch[0].length));
      if (!context.explicit && !likelyPath) return null;
      const merged = new Map<string, Completion>();
      if (options.completeKernel && (isR || isPy)) {
        const k = await queryKernelBounded(options.completeKernel, before);
        if (context.aborted) return null;
        for (const item of k?.items ?? []) {
          merged.set(item.label, { label: item.label, detail: KIND_DETAIL[item.type] ?? item.type, boost: 3 });
        }
      }
      const files = options.projectFiles?.() ?? [];
      for (const f of files) {
        if (!merged.has(f.path)) {
          merged.set(f.path, { label: f.path, type: 'file', get detail() { return uiText("File"); }, boost: 1 });
        }
      }
      if (!merged.size) return null;
      return { from, validFor: /^[^"'\\\n]*$/, options: [...merged.values()].slice(0, MAX_OPTIONS) };
    }

    // 2. Member / namespace access (`df$`, `obj@`, `pkg::`, or Python `obj.`)
    const rMember = isR ? before.match(/([A-Za-z_.][A-Za-z0-9_.]*)(\$|@|:::)([A-Za-z0-9_.]*)$|([A-Za-z_.][A-Za-z0-9_.]*)(::)([A-Za-z0-9_.]*)$/) : null;
    const pyMember = isPy ? before.match(/([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z0-9_]*)$/) : null;
    if (rMember || pyMember) {
      const merged = new Map<string, Completion>();
      let from = context.pos;
      if (rMember) {
        const obj = rMember[1] ?? rMember[4] ?? '';
        const op = rMember[2] ?? rMember[5] ?? '$';
        const tail = rMember[3] ?? rMember[6] ?? '';
        from = context.pos - tail.length;
        if (options.completeKernel) {
          const k = await queryKernelBounded(options.completeKernel, before);
          if (context.aborted) return null;
          if (k?.items.length) {
            from = line.from + Math.max(0, Math.min(k.from, before.length));
            for (const item of k.items) {
              merged.set(item.label, {
                label: item.label,
                detail: KIND_DETAIL[item.type] ?? '',
                ...(item.type === 'argument' ? { apply: item.label + ' = ' } : {}),
                boost: 3,
              });
            }
          }
        }
        if (op === '$' || op === '@') {
          for (const col of extractRMembHints(context.state.doc.toString(), obj)) {
            if (!merged.has(col)) merged.set(col, { label: col, type: 'property', get detail() { return uiText("part"); }, boost: 2 });
          }
        } else if (op === '::' || op === ':::') {
          const pkgRe = new RegExp(`\\b${obj.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:::?([A-Za-z_.][A-Za-z0-9_.]*)`, 'g');
          let pm: RegExpExecArray | null;
          const docText = context.state.doc.toString();
          while ((pm = pkgRe.exec(docText)) !== null) {
            if (!merged.has(pm[1]!)) merged.set(pm[1]!, { label: pm[1]!, type: 'function', detail: obj, boost: 2 });
          }
          if (obj === 'datasets') {
            for (const ds of R_BUILTIN_DATASETS) {
              if (!merged.has(ds)) merged.set(ds, { label: ds, type: 'variable', get detail() { return uiText("dataset"); }, boost: 1 });
            }
          }
        }
      } else if (pyMember) {
        const obj = pyMember[1]!;
        const tail = pyMember[2]!;
        from = context.pos - tail.length;
        if (options.completeKernel) {
          const k = await queryKernelBounded(options.completeKernel, before);
          if (context.aborted) return null;
          if (k?.items.length) {
            from = line.from + Math.max(0, Math.min(k.from, before.length));
            for (const item of k.items) {
              merged.set(item.label, {
                label: item.label,
                detail: KIND_DETAIL[item.type] ?? '',
                ...(item.type === 'argument' ? { apply: item.label + '=' } : {}),
                boost: 3,
              });
            }
          }
        }
        for (const attr of extractPythonMemberHints(context.state.doc.toString(), obj)) {
          if (!merged.has(attr)) merged.set(attr, { label: attr, type: 'property', get detail() { return uiText("attr"); }, boost: 1 });
        }
      }
      if (!merged.size) return null;
      return {
        from,
        validFor: isR ? /^[\p{L}\p{N}_.]*$/u : /^[\p{L}\p{N}_]*$/u,
        options: [...merged.values()].slice(0, MAX_OPTIONS),
      };
    }

    // 3. General identifier completion (live kernel + in-file symbols + language standard library)
    const wordMatch = before.match(isR ? /[\p{L}_][\p{L}\p{N}_.]*$/u : /[\p{L}_][\p{L}\p{N}_]*$/u);
    const word = wordMatch?.[0] ?? '';
    if (!context.explicit && word.length < MIN_AUTO_CHARS) return null;
    // Skip commenting prose unless explicitly invoked with Ctrl+Space
    if (!context.explicit && /^\s*#/.test(before) && (isR || isPy)) return null;

    const from = context.pos - word.length;
    const merged = new Map<string, Completion>();

    // Layer 1: Live kernel symbols (cold/non-starting; returns fast if session stopped)
    if (options.completeKernel && (isR || isPy)) {
      const k = await queryKernelBounded(options.completeKernel, before);
      if (context.aborted) return null;
      for (const item of k?.items ?? []) {
        merged.set(item.label, {
          label: item.label,
          detail: KIND_DETAIL[item.type] ?? '',
          ...(item.type === 'argument' ? { apply: item.label + (isR ? ' = ' : '=') } : {}),
          boost: item.type === 'argument' ? 4 : item.type === 'variable' ? 3 : 2,
        });
      }
    }

    // Layer 2: Identifiers already in this file
    const docText = context.state.doc.toString();
    for (const ident of extractDocumentIdentifiers(docText, lang, word, context.pos)) {
      if (!merged.has(ident)) {
        merged.set(ident, { label: ident, type: 'variable', get detail() { return uiText("in file"); }, boost: 2 });
      }
    }

    // Layer 3: Curated language vocabulary
    const vocab = isR ? R_STATIC_COMPLETIONS : isPy ? PYTHON_STATIC_COMPLETIONS : [];
    for (const item of vocab) {
      if (!merged.has(item.label)) merged.set(item.label, item);
    }

    if (!merged.size) return null;
    return {
      from,
      validFor: isR ? /^[\p{L}\p{N}_.]*$/u : /^[\p{L}\p{N}_]*$/u,
      options: [...merged.values()],
    };
  };
}

export async function editorAutocompleteExtensions(options: EditorAutocompleteOptions): Promise<Extension[]> {
  const [
    { EditorState, Prec },
    { EditorView, keymap, tooltips },
    { bracketMatching, indentOnInput, indentUnit },
    {
      autocompletion,
      closeBrackets,
      closeBracketsKeymap,
      completionKeymap,
      acceptCompletion,
      closeCompletion,
      startCompletion,
      completionStatus,
    },
    { indentMore, indentLess },
  ] = await Promise.all([
    import('@codemirror/state'),
    import('@codemirror/view'),
    import('@codemirror/language'),
    import('@codemirror/autocomplete'),
    import('@codemirror/commands'),
  ]);

  const ime = createImeGuard();
  const source = createEditorCompletionSource(options);

  const tooltipTheme = EditorView.theme({
    '&.cm-focused .cm-matchingBracket': {
      background: 'var(--color-accent-soft)',
      outline: '1px solid var(--color-accent)',
      borderRadius: '2px',
    },
    '&.cm-focused .cm-nonmatchingBracket': {
      background: 'transparent',
      color: 'var(--color-failed)',
    },
    '.cm-tooltip': {
      border: '1px solid var(--color-hairline-strong)',
      borderRadius: '8px',
      background: 'var(--color-surface)',
      boxShadow: '0 8px 24px rgb(0 0 0 / 18%)',
      color: 'var(--color-ink)',
      overflow: 'hidden',
      zIndex: '60',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      maxHeight: '15em',
      minWidth: '14em',
      fontFamily: 'var(--font-mono)',
      fontSize: '12.5px',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
      padding: '3px 10px',
      lineHeight: '1.5',
    },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      background: 'var(--color-selected)',
      color: 'var(--color-ink)',
    },
    '.cm-completionDetail': {
      float: 'right',
      marginLeft: '2em',
      color: 'var(--color-meta)',
      fontFamily: 'var(--font-ui)',
      fontSize: '11.5px',
      fontStyle: 'normal',
    },
    '.cm-completionMatchedText': {
      textDecoration: 'none',
      fontWeight: '650',
      color: 'var(--color-accent-strong)',
    },
  });

  return [
    tooltipTheme,
    EditorView.domEventHandlers({
      compositionstart: () => { ime.onCompositionStart(); return false; },
      compositionend: () => { ime.onCompositionEnd(); return false; },
      blur: () => { ime.onBlur(); return false; },
      keydown: event => {
        if (ime.isBlocked(event)) {
          if (event.key === 'Escape') event.stopPropagation();
          return true;
        }
        return false;
      },
    }),
    bracketMatching(),
    closeBrackets(),
    indentOnInput(),
    indentUnit.of(options.language === 'r' ? '  ' : '    '),
    EditorState.tabSize.of(options.language === 'r' ? 2 : 4),
    autocompletion({
      override: [source],
      activateOnTyping: true,
      icons: false,
      interactionDelay: 0,
      maxRenderedOptions: MAX_OPTIONS,
    }),
    tooltips({ parent: document.body }),
    Prec.high(keymap.of([
      {
        key: 'Tab',
        preventDefault: true,
        shift: indentLess,
        run: target => {
          if (target.composing) return false;
          if (completionStatus(target.state) === 'active') {
            acceptCompletion(target);
            return true;
          }
          return indentMore(target);
        },
      },
      {
        key: 'Enter',
        run: target => {
          if (target.composing) return false;
          if (completionStatus(target.state) === 'active') return acceptCompletion(target);
          return false;
        },
      },
      {
        key: 'Escape',
        run: target => {
          if (target.composing) return false;
          if (completionStatus(target.state) === 'active') return closeCompletion(target);
          return false;
        },
      },
      { key: 'Ctrl-Space', run: startCompletion },
      ...closeBracketsKeymap,
      ...completionKeymap,
    ])),
  ];
}
