// Real macOS updater exercise. No access to a release server or signing account.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { _electron as electron } from 'playwright-core';
import { build } from 'electron-builder';
import { desktopBuild } from '../build.mjs';
import { installRho } from '../release.mjs';
import { candidate } from '../../scripts/release/candidate.mjs';
import { inspect, verify } from '../../scripts/release/store.mjs';
import { read } from '../../scripts/release/versions.mjs';

const signer = process.env.RCODESIGN || 'rcodesign';
const onQuit = process.argv.includes('--quit');
const home = fs.realpathSync(fs.mkdtempSync('/tmp/rho-updater-'));
const id = 'org.yulab.rho.test-' + randomUUID().toLowerCase();
const key = join(home, 'test.pem');
const running = join(home, 'running');
const store = process.env.RHO_TEST_RELEASE_STORE;
const paired = store && verify(store);
const mac = paired && paired.desktops['darwin-arm64'];
if (paired) assert.equal(paired.rho.release, mac.release, 'Select a paired release');
const from = '0.5.38', next = paired ? mac.version : '0.5.39';
const installed = () => read(join(bundle, 'Contents/Resources/desktop-composition.json'));
const bundle = join(home, from, 'mac-arm64/Rho.app');
const bin = join(bundle, 'Contents/Resources/service/bin');
const env = { HOME: home, RHO_HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
const run = (...args) => execFileSync(join(bin, 'node'), [join(bin, 'rho'), ...args], { env, cwd: home, encoding: 'utf8' });
const project = join(home, 'Study');
async function cell(code) {
  const args = [join(bin, 'rho'), 'tool', 'kernel_run', JSON.stringify({ language: 'python', code }),
    '--as', 'update-test', '--project', project];
  const result = await promisify(execFile)(join(bin, 'node'), args, { env, cwd: home, timeout: 75000 });
  const { value } = JSON.parse(result.stdout);
  assert.equal(value.state, 'done');
  return value.output.trim();
}
const status = () => JSON.parse(run('--status')).status;
const sign = (...args) => execFileSync(signer, ['-C', '/dev/null', ...args], { stdio: 'pipe' });
const zip = `Rho-${next}-arm64.zip`;
let corrupt = true, app, downloads = 0, checks = 0, wrongSigner;
const feed = createServer((req, res) => {
  const file = req.url.split('?')[0].slice(1);
  if (file === 'latest-mac.yml') {
    checks++;
    if (corrupt && wrongSigner) return res.end(JSON.stringify(wrongSigner));
  }
  else if (file === zip) {
    downloads++;
    if (corrupt && !wrongSigner) return res.end('damaged zip');
  } else { res.writeHead(404); return res.end(); }
  const path = corrupt && wrongSigner ? join(home, 'rejected.zip') : join(home, next, file);
  res.setHeader('Content-Length', fs.statSync(path).size);
  fs.createReadStream(path).pipe(res);
});

async function pack(version) {
  let selection;
  if (paired && version === next) {
    const { dir, release } = inspect(store, paired.rho.release);
    const files = join(dir, 'platforms');
    const rho = candidate(files, files, paired.rho.version);
    assert.equal(rho.selection.sha256, (release.desktops?.['darwin-arm64'] ?? release.desktop).bundledRhoSha256);
    selection = installRho(home, rho);
  }
  const opts = desktopBuild(`http://127.0.0.1:${feed.address().port}/`, join(home, version), selection);
  const { config } = opts;
  config.appId = id;
  if (version === from) config.compression = 'store';
  config.extraMetadata = { version, main: 'update-entry.cjs' };
  config.files.push({ from: 'test', to: '.', filter: ['update-entry.cjs'] });
  const afterPack = config.afterPack;
  config.afterPack = ctx => {
    afterPack(ctx);
    const resources = join(ctx.appOutDir, 'Rho.app/Contents/Resources');
    fs.writeFileSync(join(resources, 'fixture.json'), JSON.stringify({ home, next }));
  };
  config.afterSign = ({ appOutDir }) => {
    const target = join(appOutDir, 'Rho.app');
    sign('sign', '--timestamp-url', 'none', '--exclude', '**', '--pem-source', key, target);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', target]);
  };
  await build(opts);
}

// Give the negative control an accurate checksum but a different signer.
async function otherSignature() {
  const target = join(home, next, 'mac-arm64/Rho.app');
  const rejected = join(home, 'rejected.zip');
  sign('generate-self-signed-certificate', '--person-name', 'Rho wrong test signer',
    '--validity-days', '1', '--pem-unified-file', key);
  sign('sign', '--timestamp-url', 'none', '--exclude', '**', '--pem-source', key, target);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', '--zlibCompressionLevel', '1', target, rejected]);
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(rejected)) hash.update(chunk);
  return { version: next, files: [{ url: zip, sha512: hash.digest('base64'), size: fs.statSync(rejected).size }] };
}

async function until(label, condition, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  do {
    if (await condition()) return;
    await delay(200);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + label);
}
const updateMenu = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items
  .find(item => item.label.startsWith('Update'))?.submenu.items.map(i => i.label));
const click = label => app.evaluate(({ Menu }, label) => {
  Menu.getApplicationMenu().items.find(item => item.label.startsWith('Update')).submenu.items.find(i => i.label === label).click();
}, label);

try {
  console.log('Isolated updater exercise', home, id);
  fs.mkdirSync(join(home, 'Library/Application Support'), { recursive: true });
  fs.writeFileSync(running, '');
  await new Promise(resolve => feed.listen(0, '127.0.0.1', resolve));
  sign('generate-self-signed-certificate', '--person-name', 'Rho local updater test',
    '--validity-days', '1', '--pem-unified-file', key);
  await pack(from);
  await pack(next);
  fs.unlinkSync(key);
  if (onQuit) wrongSigner = await otherSignature();
  if (fs.existsSync(key)) fs.unlinkSync(key);
  assert.equal(status().running, false);
  app = await electron.launch({ executablePath: join(bundle, 'Contents/MacOS/Rho'), env, timeout: 20000 });
  const page = await app.firstWindow({ timeout: 15000 });
  await page.locator('.connect-trigger.live').first().waitFor({ timeout: 12000 });
  const before = status();
  console.log('pre-update menu', await updateMenu());
  assert.ok(before.lock.process.startsWith(join(home, 'Library/Application Support/Rho Desktop/runtimes/')));
  await click('Check for Updates');
  const error = onQuit ? 'macOS could not verify' : 'Update failed';
  await until('update rejection', async () => (await updateMenu()).some(s => s.startsWith(error)));
  assert.equal(downloads, 1);
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), from);
  assert.ok(!(await updateMenu()).includes('Restart to Update…'));
  await page.screenshot({ path: join(home, 'rejected.png'), scale: 'css' });
  console.log(onQuit ? 'Wrong identity rejected' : 'Corrupt ZIP rejected', 'waiting for the scheduled check');
  corrupt = false;
  await until('native update ready', async () => (await updateMenu()).includes('Restart to Update…'), 60);
  console.log('ready menu', await updateMenu());
  assert.deepEqual([checks, downloads], [2, 2]);
  assert.equal(status().pid, before.pid);
  fs.mkdirSync(project);
  run('open', project, '--no-browser', '--json');
  const during = cell(`import pathlib, os, time
sample = 42
pathlib.Path("started").touch()
for _ in range(600):
    if pathlib.Path("continue").exists(): break
    time.sleep(0.1)
else: raise TimeoutError()
with open("result", "a") as f: f.write("once")
print(sample, os.getpid())`);
  during.catch(() => {}); // Await the result after the native install.
  await until('running Python cell', () => fs.existsSync(join(project, 'started')));
  await app.evaluate(({ dialog }, later) => { dialog.showMessageBox = async () => ({ response: later ? 1 : 0 }); }, onQuit);
  if (onQuit) {
    await click('Restart to Update…');
    await until('Later', async () => (await updateMenu()).includes('Restart to Update…'));
    await app.close();
  } else {
    const closed = app.waitForEvent('close', { timeout: 15000 });
    await click('Restart to Update…');
    await closed;
  }
  app = null;
  if (onQuit) {
    await until('install on quit', () => fs.existsSync(join(bundle, 'Contents/Resources/desktop-composition.json'))
      && installed().desktop.version === next);
    await delay(2500);
    assert.equal(fs.existsSync(join(home, 'connected')), false);
  } else {
    await until('relaunch and reconnect', () => fs.existsSync(join(home, 'connected')), 45);
    assert.equal(fs.readFileSync(join(home, 'connected'), 'utf8'), next);
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  assert.equal(installed().desktop.version, next);
  if (paired) assert.equal(installed().rho.version, paired.rho.version);
  assert.equal(status().version, before.version);
  console.log('New bundled Rho', installed().rho.version, 'running service', before.version);
  assert.equal(status().pid, before.pid);
  assert.equal(fs.existsSync(join(project, 'result')), false);
  fs.writeFileSync(join(project, 'continue'), '');
  const output = await during;
  assert.match(output, /^42 \d+$/);
  assert.equal(await cell('print(sample + 1, os.getpid())'), output.replace(/^42/, '43'));
  assert.equal(fs.readFileSync(join(project, 'result'), 'utf8'), 'once');
  console.log(onQuit ? 'Installed on quit' : 'Restarted', next, 'with the same service and Python PIDs, one result.');
  if (!onQuit) {
    fs.unlinkSync(running);
    await until('restarted test app exit', () => fs.existsSync(join(home, 'closed')));
  }
} finally {
  fs.rmSync(key, { force: true });
  fs.rmSync(running, { force: true });
  if (app) await app.close().catch(() => {});
  feed.close();
  if (fs.existsSync(bin) && status().running) run('--stop', '--stop-sessions');
}

const evidence = join(process.cwd(), '../work/desktop', onQuit ? 'quit' : 'restart');
fs.mkdirSync(evidence, { recursive: true });
for (const name of onQuit ? ['rejected.png'] : ['rejected.png', 'reopened.png'])
  fs.copyFileSync(join(home, name), join(evidence, name));
fs.rmSync(home, { recursive: true, force: true });
