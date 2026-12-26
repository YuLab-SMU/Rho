const { execFile } = require('node:child_process');
const { join } = require('node:path');
const { promisify } = require('node:util');
const execute = promisify(execFile);

// LaunchServices does not read the interactive shell profile. Make the bundled
// commands and common macOS install locations visible to Rho and its children.
function serviceCommand(resources, home) {
  const bin = join(resources, 'service/bin');
  const paths = [bin, join(home, '.local/bin'), join(home, '.npm-global/bin'), '/opt/homebrew/bin',
    '/usr/local/bin', process.env.PATH, '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const env = { ...process.env, PATH: paths.filter(Boolean).join(':') };
  return async (...args) => {
    const { stdout } = await execute(join(bin, 'node'), [join(bin, 'rho'), ...args], {
      env, cwd: home, timeout: 70000,
    });
    // Background startup prints human-readable text after the first JSON line.
    return JSON.parse(stdout.split('\n', 1)[0]);
  };
}

function serviceOrigin(status) {
  if (status.running !== true || status.answers !== 200 || !Number.isSafeInteger(status.pid)
      || status.pid <= 0 || status.pid !== status.lock?.pid
      || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(status.url)
      || new URL(status.url).origin !== status.url) throw new Error('No verified local Rho service.');
  return status.url;
}

async function connect(cli, folder, previousState) {
  let status, project;
  if (folder) {
    // "open" can select a different running service that already owns the project.
    const { open } = await cli('open', folder, '--no-browser', '--json');
    status = (await cli('--status', '--state-dir', open.state)).status;
    project = open.projectId;
  } else {
    status = (await cli('--status')).status;
    if (previousState && previousState !== status.state) {
      // A folder may belong to a different, explicitly configured service.
      // Do not replace it with a default service on reconnect.
      status = (await cli('--status', '--state-dir', previousState)).status;
    } else if (status.running === false) {
      // Another client can win the startup race. Recheck the lock either way.
      const started = await cli('--background').catch(() => null);
      const state = started?.ready?.startup?.state ?? status.state;
      status = (await cli('--status', '--state-dir', state)).status;
    }
  }
  const origin = serviceOrigin(status);
  const reply = await fetch(origin + '/api/v2/project.list', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  const { apiVersion, ok, value } = await reply.json();
  if (!reply.ok || apiVersion !== '2.0' || !ok || !Array.isArray(value)) throw new Error('Unexpected Rho response.');
  const projects = new Set(value.filter(p => !p.missingRoot).map(p => p.id));
  if (folder && !projects.has(project)) throw new Error('The folder is unavailable.');
  return { origin, projects, project, state: status.state, version: status.version };
}

function localPage(url, origin) {
  const page = URL.parse(url);
  return page?.protocol === 'http:' && page.origin === origin && !page.username && !page.password
    && page.pathname === '/' && !page.search && !new URLSearchParams(page.hash.slice(1)).has('pair');
}

// Persist only read-only address fields, never a URL, credentials or an action.
function place(hash) {
  const from = new URLSearchParams(hash.slice(1)), to = new URLSearchParams();
  for (const key of ['project', 'page', 'workspace', 'conversation', 'panel', 'view']) {
    const value = from.get(key);
    if (value && /^[A-Za-z0-9._:@-]{1,128}$/.test(value)) to.set(key, value);
  }
  return to.has('project') ? '#' + to : '';
}

module.exports = { serviceCommand, serviceOrigin, connect, localPage, place };
