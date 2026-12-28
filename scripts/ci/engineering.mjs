// Advisory trends for production sources. Run from the same pair of checkouts
// as verification. The baseline is reviewed separately and never auto-updated.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));
const baseline = new URL('./engineering-baseline.json', import.meta.url);
const owners = { Rho: root, 'Rho-plugins': path.resolve(root, '../Rho-plugins') };

export function production(file) {
  return /^(?:src|web|desktop|(?:plugins|packages)\/[^/]+\/(?:src|runners|py|r))\//.test(file)
    && !file.startsWith('desktop/test/') && !file.endsWith('.generated.ts') && /\.(?:tsx?|[cm]?js|css|R|py)$/.test(file);
}

export function measure(file, text) {
  const lines = text ? text.replace(/\n$/, '').split('\n').length : 0;
  if (!/\.(tsx?|[cm]?js)$/.test(file)) return { lines };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw new Error('Could not parse ' + file);
  const line = position => source.getLineAndCharacterOfPosition(position).line;
  const stats = { lines, longest: 0, longFunctions: 0, states: 0, effects: 0, props: 0, ports: 0, picked: 0, used: 0 };
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.text;
      if (name === 'useState') stats.states++;
      if (name === 'useEffect' || name === 'useLayoutEffect') stats.effects++;
    }
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      stats.props = Math.max(stats.props, node.attributes.properties.length);
    }
    if (ts.isFunctionLike(node) && node.body) {
      const span = line(node.end) - line(node.getStart(source)) + 1;
      stats.longest = Math.max(stats.longest, span);
      if (span > 800) stats.longFunctions++;
      if (ts.isMethodDeclaration(node) && node.name.getText(source) === 'operationPorts') {
        const result = node.body.statements.find(ts.isReturnStatement)?.expression;
        if (result && ts.isObjectLiteralExpression(result)) {
          stats.ports = new Set(result.properties.map(p => p.name?.getText(source))).size;
        }
      }
      if (node.parameters[0]?.name.getText(source) === 'this') {
        const used = new Set();
        function members(child) {
          if (ts.isPropertyAccessExpression(child) && child.expression.kind === ts.SyntaxKind.ThisKeyword) used.add(child.name.text);
          if (ts.isElementAccessExpression(child) && child.expression.kind === ts.SyntaxKind.ThisKeyword
            && ts.isStringLiteral(child.argumentExpression)) used.add(child.argumentExpression.text);
          ts.forEachChild(child, members);
        }
        const type = node.parameters[0].type;
        if (type && ts.isTypeReferenceNode(type) && type.typeName.getText(source) === 'Pick') {
          const keys = type.typeArguments?.[1];
          if (keys) stats.picked = Math.max(stats.picked, ts.isUnionTypeNode(keys) ? keys.types.length : 1);
        }
        for (const param of node.parameters) if (param.initializer) members(param.initializer);
        members(node.body);
        stats.used = Math.max(stats.used, used.size);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return Object.fromEntries(Object.entries(stats).filter(([, n]) => n));
}

// Match the audit's trimmed eight-line windows. Count a maximal pair once,
// including comments and data. A match is a reason to inspect, never to merge.
export function duplicates(sources) {
  const windows = new Map(), pairs = new Map();
  for (const [file, text] of sources) {
    const lines = text.replace(/\n$/, '').split('\n').map(l => l.trim());
    for (let i = 0; i + 8 <= lines.length; i++) {
      const key = lines.slice(i, i + 8).join('\n');
      if (key.length < 100) continue;
      const hits = windows.get(key) ?? [];
      for (const [other, prev, j] of hits) {
        if (file === other || (i && j && lines[i - 1] === prev[j - 1] && lines.slice(i - 1, i + 7).join('\n').length >= 100)) continue;
        let start = i, end = i + 8;
        while (start && start + j > i && lines[start - 1] === prev[start + j - i - 1]) start--;
        while (end < lines.length && lines[end] === prev[end + j - i]) end++;
        if (lines.slice(start, end).join('\n').length < 250) continue;
        const pair = [other, start + j - i + 1, file, start + 1, end - start];
        pairs.set(JSON.stringify(pair), pair);
      }
      hits.push([file, lines, i]);
      windows.set(key, hits);
    }
  }
  return [...pairs.values()].sort((a, b) => b[4] - a[4]);
}

const watch = [
  /^web\/(?:(?:use-)?conversation[-.]|use-graph-|(?:main|graph|shell-(?:state|routes|views|observation)|command-words|mcp-(?:manage|editor)|layout-(?:gallery|save))\.)/,
  /^web\/shell\/(?:workspace(?:-(?:windows|views-bridge|narrow|body))?|layout-edits)\./,
  /^src\/(?:conversation\/|browser-management[-.]|(?:server|conversations|service-client|local-mcp|local-apps|processes)\.)/,
  /^src\/graph\/(?:service|hot-graph|graph-inputs|cold-records|project-watch)\./,
  /^plugins\/kernel\/src\/(?:index|ui|checkpoint[-\w]*|session-(?:close|control|launch))\./,
  /^plugins\/(?:tables\/src\/ui[-.]|(?:agent|console|kernel)\/src\/process-group\.)/,
  /^packages\/process\/src\//,
];

// Classify by source path, not by guessing the purpose of individual lines.
function category(file) {
  if (/\.css$|\/(?:ui-)?styles\.ts$/.test(file)) return 'styles';
  if (/\/i18n\/|\/[\w-]*zh-CN\.tsx?$/.test(file)) return 'translations';
  if (/^src\/contracts\/|\/(?:[\w-]+-)?(?:contracts?|operations)\.ts$/.test(file)) return 'contracts';
  return 'implementation';
}

export function snapshot(sources) {
  const entries = {};
  const totals = { files: sources.size, lines: 0, largeFiles: 0, longFunctions: 0, duplicatePairs: 0 };
  const linesByCategory = {};
  for (const [file, text] of sources) {
    const stats = measure(file, text);
    const kind = category(file);
    linesByCategory[kind] = (linesByCategory[kind] ?? 0) + stats.lines;
    totals.lines += stats.lines;
    if (stats.lines >= 1000) totals.largeFiles++;
    totals.longFunctions += stats.longFunctions ?? 0;
    if (watch.some(pattern => pattern.test(file)) || stats.lines >= 1000 || stats.longest > 800 || stats.ports || stats.used || stats.picked) entries[file] = stats;
  }
  const pairs = duplicates(sources);
  totals.duplicatePairs = pairs.length;
  const implementation = pairs.filter(([a, , b]) => category(a) === 'implementation' && category(b) === 'implementation');
  totals.implementationPairs = implementation.length;
  totals.implementationLines = linesByCategory.implementation ?? 0;
  return { totals, entries, pairs, implementation, linesByCategory };
}

export function changes(before, after) {
  const warnings = [];
  for (const [file, metrics] of Object.entries({ totals: after.totals, ...after.entries })) {
    const prior = file === 'totals' ? before.totals : before.entries[file];
    if (!prior) warnings.push(file + ' entered the report');
    else for (const [key, value] of Object.entries(metrics)) {
      if (value > (prior[key] ?? 0)) warnings.push(file + ' ' + key + ' ' + (prior[key] ?? 0) + ' → ' + value);
    }
  }
  return warnings;
}

export function report(snapshotOnly = false) {
  const sources = new Map(), touched = {};
  for (const [name, cwd] of Object.entries(owners)) {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).split('\0').filter(Boolean);
    const tracked = git('ls-files', '-z');
    const added = git('ls-files', '-zo', '--exclude-standard');
    touched[name] = {
      latestCommit: git('log', '--first-parent', '-1', '--format=', '-z', '--name-only', 'HEAD').filter(production).length,
      workingTree: [...git('diff', '-z', '--name-only', 'HEAD'), ...added].filter(production).length,
    };
    for (const file of [...tracked, ...added].filter(production).sort()) {
      const location = path.join(cwd, file);
      if (existsSync(location) && lstatSync(location).isFile()) sources.set(file, readFileSync(location, 'utf8'));
    }
  }
  const { totals, entries, pairs, implementation, linesByCategory } = snapshot(sources);
  if (snapshotOnly) {
    const rows = Object.entries(entries).map(([file, stats]) => '    ' + JSON.stringify(file) + ': ' + JSON.stringify(stats));
    console.log('{\n  "totals": ' + JSON.stringify(totals) + ',\n  "entries": {\n' + rows.join(',\n') + '\n  }\n}');
    return;
  }
  const warnings = changes(JSON.parse(readFileSync(baseline, 'utf8')), { totals, entries });
  console.log('Engineering trends (advisory)', totals, linesByCategory, touched);
  for (const warning of warnings) console.log('Review', warning);
  for (const [a, i, b, j, count] of implementation.slice(0, 5)) console.log('Matching lines', count, a, i, b, j);
  return { totals, linesByCategory, touched, entries, warnings, pairs };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) report(process.argv.includes('--snapshot'));
