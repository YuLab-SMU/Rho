const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { launcher } = require('./platform.cjs');
const { promisify } = require('node:util');
const { checkService, projectList } = require('./compatibility.cjs');
const execute = promisify(execFile);

function serviceCommand(resources, home) {
  const { executable, cli, env } = launcher(resources, home);
  const run = async (...args) => {
    const { stdout } = await execute(executable, args, {
      env, cwd: home, timeout: 70000, windowsHide: true,
    });
    // Background startup prints human-readable text after the first JSON line.
    return JSON.parse(stdout.split('\n', 1)[0]);
  };
  const command = (...args) => run(cli, ...args);
  // Older bundles expose only cli.js. On Windows avoid two extra Node
  // processes when the verified bundle provides a combined launcher.
  const start = join(dirname(cli), 'desktop-start.js');
  if (process.platform === 'win32' && existsSync(start)) command.start = () => run(start);
  return command;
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
    // A new registration would write to the default service.
    const current = (await cli('--status')).status;
    if (current.running) await checkService(serviceOrigin(current));
    // "open" can select a different running service that already owns the project.
    const { open } = await cli('open', folder, '--no-browser', '--json');
    status = (await cli('--status', '--state-dir', open.state)).status;
    project = open.projectId;
  } else if (!previousState && cli.start) {
    status = (await cli.start()).status;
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
  await checkService(origin);
  const value = await projectList(origin);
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
