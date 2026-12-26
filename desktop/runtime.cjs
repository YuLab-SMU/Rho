// The resident CLI, its child processes and the WebUI it serves outlive the
// .app that launched them. Never switch the files under an existing process.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join, resolve, sep } = require('node:path');

function fingerprint(root) {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  function visit(relative) {
    const path = join(root, relative);
    const stat = fs.lstatSync(path);
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(path);
      if (!resolve(path, '..', target).startsWith(root + sep) || target.startsWith('/'))
        throw new Error('External service link.');
      hash.update(JSON.stringify(['link', relative, target]));
    } else if (stat.isDirectory()) {
      hash.update(JSON.stringify(['dir', relative]));
      for (const name of fs.readdirSync(path).sort()) visit(join(relative, name));
    } else if (stat.isFile()) {
      hash.update(JSON.stringify(['file', relative, stat.size, stat.mode & 0o111]));
      const fd = fs.openSync(path, 'r');
      try {
        for (let count; (count = fs.readSync(fd, chunk)) > 0;) hash.update(chunk.subarray(0, count));
      } finally { fs.closeSync(fd); }
    } else throw new Error('Unexpected service file.');
  }
  visit('');
  return hash.digest('hex');
}

function retainedRuntime(resources, profile) {
  const source = join(resources, 'service');
  const id = fingerprint(source);
  const parent = join(profile, 'runtimes');
  const destination = join(parent, id);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(parent).isDirectory()) throw new Error('Unexpected runtime directory.');
  if (!fs.existsSync(destination)) {
    const staging = fs.mkdtempSync(join(parent, '.staging-'));
    try {
      fs.cpSync(source, join(staging, 'service'), {
        recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
      });
      if (fingerprint(join(staging, 'service')) !== id) throw new Error('Incomplete service copy.');
      fs.renameSync(staging, destination);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  } else if (fs.lstatSync(destination).isSymbolicLink() || fingerprint(join(destination, 'service')) !== id) {
    throw new Error('The retained service files changed.');
  }
  return destination;
}

module.exports = { retainedRuntime, fingerprint };
