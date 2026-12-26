// Distribution targets are explicit. A Core package alone does not imply
// desktop support. Keep the same identifiers as the npm platform packages.
const path = require('node:path');
const host = process.platform + '-' + process.arch;
const targets = {
  'darwin-arm64': { os: 'darwin', arch: 'arm64', node: 'node', core: 'rho-core',
    feed: 'latest-mac.yml', artifact: version => 'Rho-' + version + '-arm64.zip' },
  'win32-x64': { os: 'win32', arch: 'x64', node: 'node.exe', core: 'rho-core.exe',
    feed: 'latest.yml', artifact: version => 'Rho-' + version + '-win32-x64.exe' },
};
function target(id = host) {
  if (!Object.hasOwn(targets, id)) throw new Error('Unsupported desktop target: ' + id);
  return targets[id];
}

function layout(home, env = process.env, id = host) {
  const windows = target(id).os === 'win32';
  const { join } = windows ? path.win32 : path.posix;
  const base = windows ? env.LOCALAPPDATA || join(home, 'AppData', 'Local') : join(home, 'Library', 'Application Support');
  return {
    profile: join(base, 'Rho Desktop'),
    logs: env.RHO_LOG_DIR || (windows ? join(base, 'Rho', 'logs') : join(home, 'Library', 'Logs', 'Rho')),
    windows,
  };
}

// Use argv, never a shell or a global rho shim. Windows environment keys
// are case insensitive, and Node selects just one of Path and PATH.
function launcher(resources, home, environment = process.env, id = host) {
  const windows = target(id).os === 'win32';
  const { join, delimiter } = windows ? path.win32 : path.posix;
  const bin = join(resources, 'service', 'bin');
  const env = { ...environment };
  const paths = [bin];
  if (windows) {
    const inherited = env.Path ?? env.PATH;
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    paths.push(inherited, env.APPDATA && join(env.APPDATA, 'npm'));
  } else {
    paths.push(join(home, '.local/bin'), join(home, '.npm-global/bin'), '/opt/homebrew/bin',
      '/usr/local/bin', env.PATH, '/usr/bin', '/bin', '/usr/sbin', '/sbin');
  }
  env.PATH = paths.filter(Boolean).join(delimiter);
  return { executable: join(bin, target(id).node),
    cli: join(resources, 'service', 'node_modules', '@rho-workspace', 'rho', 'dist', 'cli.js'), env };
}
module.exports = { host, target, layout, launcher };
