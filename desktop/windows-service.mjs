import { cpSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

// Only these versions have been checked for static imports from the bundled
// consumers. In particular, mcp-consumer.mjs uses createRequire().resolve()
// for the SDK, so keep the protocol packages whole. Never change the npm tree.
const reviewed = new Map([
  ['csv-parse', '7.0.3'],
  ['diff', '9.0.0'],
  ['entities', '7.0.1'],
  ['hono', '4.13.28'],
  ['yaml', '2.9.1'],
  ['zod-to-json-schema', '3.25.2'],
]);

// These private dependency graphs have a single entry per loader. Keep
// the original entry path, package metadata, notices and external imports.
const compact = [
  ['diff', 'libesm/index.js', 'esm'],
  ['yaml', 'dist/index.js', 'cjs'],
  ['zod-to-json-schema', 'dist/esm/index.js', 'esm'],
  ['zod-to-json-schema', 'dist/cjs/index.js', 'cjs'],
];

const packageName = specifier => specifier.split('/', 1)[0];
const dependency = file => file.startsWith('node_modules/') && !file.includes('/node_modules/')
  ? packageName(file.slice('node_modules/'.length)) : undefined;

async function bundleEntry(build, workingDir, graph, name, entry, format) {
  const result = await build({
    absWorkingDir: workingDir, entryPoints: ['./' + entry], platform: 'node', target: 'node22',
    bundle: true, packages: 'external', format, treeShaking: false, keepNames: true,
    write: false, metafile: true,
  });
  const files = new Set(Object.keys(result.metafile.inputs));
  if (result.outputFiles.length !== 1 || !files.has(entry) || files.size < 2) return;
  for (const file of files) {
    if (dependency(file) !== name || !graph[file] || !file.endsWith('.js')) return;
  }
  // Never remove a file used directly by another consumer or loader.
  for (const [file, { imports }] of Object.entries(graph)) {
    if (!files.has(file) && imports.some(i => !i.external && i.path !== entry && files.has(i.path))) return;
  }
  return { files, bytes: result.outputFiles[0].contents };
}

export async function copyWindowsService(root, target) {
  const selected = new Set();
  for (const [name, version] of reviewed) {
    const manifest = join(root, 'node_modules', name, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (pkg.name === name && pkg.version === version) selected.add(name);
  }
  const local = (file, base = root) => relative(base, file).split(sep).join('/');
  const omitted = new Set(), bundles = new Map(), scripts = [], entryPoints = [];
  for (const item of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const file = join(item.parentPath, item.name);
    if (/\.d\.[cm]?ts$/.test(item.name)) omitted.add(file);
    if (!/\.[cm]?js$/.test(item.name)) continue;
    const path = local(file);
    if (selected.has(dependency(path))) scripts.push(path);
    // Any other script can be an independent CLI, worker or lazy import.
    // Use distinct output names even for index.js and index.cjs siblings.
    else if (!path.startsWith('dist/web/')) entryPoints.push({ in: './' + path, out: String(entryPoints.length) });
  }
  if (scripts.length && entryPoints.length) {
    const { build } = await import('esbuild');
    // Trace relative imports from the physical directory. The copy filter still receives the original paths.
    const workingDir = realpathSync(root);
    const { metafile } = await build({
      absWorkingDir: workingDir, entryPoints, platform: 'node', conditions: ['module-sync'],
      bundle: true, treeShaking: false, format: 'esm', write: false, outdir: 'unused', metafile: true,
      plugins: [{
        name: 'windows-service',
        setup(context) {
          // Follow both require and import branches. All other consumers
          // are already roots, including packages with optional peers.
          context.onResolve({ filter: /.*/ }, ({ kind, path, resolveDir }) => {
            if (kind === 'entry-point' || selected.has(packageName(path))) return;
            if (path.startsWith('.') && selected.has(dependency(local(resolve(resolveDir, path), workingDir)))) return;
            return { path, external: true };
          });
        },
      }],
    });
    // A missing entry could mean a dynamic consumer. Keep those packages intact.
    const inputs = new Set(Object.keys(metafile.inputs));
    const reached = new Set(scripts.filter(path => inputs.has(path)).map(dependency));
    for (const path of scripts) {
      if (reached.has(dependency(path)) && !inputs.has(path)) omitted.add(join(root, path));
    }
    for (const [name, path, format] of compact) {
      const entry = 'node_modules/' + name + '/' + path;
      if (!selected.has(name) || !inputs.has(entry)) continue;
      const bundle = await bundleEntry(build, workingDir, metafile.inputs, name, entry, format);
      if (!bundle) continue;
      for (const file of bundle.files) omitted.add(join(root, file));
      bundles.set(entry, bundle.bytes);
    }
  }
  cpSync(root, target, { recursive: true, verbatimSymlinks: true, filter: file => !omitted.has(file) });
  for (const [entry, bytes] of bundles) writeFileSync(join(target, entry), bytes, { flag: 'wx' });
}
