import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { detectScriptLanguage, parseProjectScriptFile } from '../dist/graph/ast-lineage.js';
import { WorkLayersService } from '../dist/graph/service.js';
import { ranFiles } from '../dist/work-graph.js';

const scripts = [
  ['clean.sh', 'bash', 'f=raw.csv\ncat "$f" > clean.csv\n# cat bad.csv\necho "cat fake"\nsort < clean.csv | tee rank.tsv\ncp rank.tsv saved.tsv\ncat "$UNKNOWN" > ../outside',
    ['raw.csv','clean.csv','rank.tsv'], ['clean.csv','rank.tsv','saved.tsv']],
  ['Snakefile', 'snakemake', 'rule summarize:\n    input:\n        table="clean.csv", meta="meta.csv"\n    output: "summary.tsv"\n    shell: "cmd {input} > {output}"\nrule sample:\n    input: "raw/{sample}.csv"\n    output: expand("out/{s}", s=ids)', ['clean.csv','meta.csv'], ['summary.tsv']],
  ['main.nf','nextflow',`workflow {
    samples = Channel.fromPath('inputs.csv')
}
process SUM {
    input:
    path data
    output:
    path 'out.tsv', emit: table
    path "*.bam"
    script:
    """
    echo "path 'ignore.csv'"
    """
}`, ['inputs.csv'],['out.tsv']],
  ['Makefile','make','IN := raw.csv\n.PHONY: all\nall: clean.tsv\nclean.tsv: $(IN) tool.sh | results\n\tcat $< > $@\n%.log: %.csv\n', ['clean.tsv','raw.csv','tool.sh'], ['clean.tsv']],
  ['report.ts','typescript',`import fs from 'node:fs'
const dir: string = 'data'
const raw = fs.readFileSync(path.join(dir, 'counts.csv'))
await fs.promises.writeFile("result.json", raw)
fs.readFileSync(process.env.FILE)
function test(dir:string) { fs.readFileSync(dir) }`, ['data/counts.csv'], ['result.json']],
  ['merge.mjs','javascript',`import { readFile, writeFile } from 'node:fs/promises'
const name='sample'
const txt=await readFile(\`data/\${name}.txt\`)
await writeFile('out.txt', txt)
fs.copyFileSync('out.txt','copy.txt')
// readFile('false.csv')`, ['data/sample.txt','out.txt'], ['out.txt','copy.txt']],
  ['analysis.sql','sql',`-- copy ignored from 'x.csv'
COPY samples FROM 'raw.csv' WITH (FORMAT CSV);
COPY (SELECT * FROM read_parquet('dataset.parquet')) TO 'clean.csv';
SELECT 'read_csv(''not.csv'')' FROM read_csv_auto('more.csv');
SELECT * FROM t INTO OUTFILE 'x.tsv';`, ['raw.csv','dataset.parquet','more.csv'], ['clean.csv','x.tsv']],
  ['analysis.ipynb','ipynb',JSON.stringify({metadata:{kernelspec:{language:'python'}},cells:[
    {cell_type:'markdown',source:["open('fake.csv')"]},{cell_type:'code',source:['import pandas as pd\n',"pd.read_csv('raw.csv').to_csv('out.csv')"],outputs:[{text:"open('not.txt')"}]}]}), ['raw.csv'], ['out.csv']],
];
async function project(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-scripts-')));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  return { id:'scripts', name:'Scripts', root };
}
for (const [file, language, code, reads, writes] of scripts) {
  test('static project I/O for ' + file, async t => {
    const p = await project(t);
    const abs = path.join(p.root, file);
    await fs.writeFile(abs, code);
    assert.equal(detectScriptLanguage(file), language);
    const result = await parseProjectScriptFile(abs, file, p);
    assert.deepEqual(result?.staticReads.sort(), reads.slice().sort());
    assert.deepEqual(result?.staticWrites.sort(), writes.slice().sort());
    assert.ok(ranFiles('run ' + file, p).has(file));
  });
}
test('Work Graph retains language and declared file dependencies on a warm index', async t => {
  const p = await project(t);
  const graph = new WorkLayersService({ nativeSources: { claudeDir: path.join(p.root, 'no-c'), codexDir: path.join(p.root, 'no-x') } });
  t.after(() => graph.close());
  for (const [file,,code] of scripts) await fs.writeFile(path.join(p.root, file), code);
  for (let i = 0; i < 2; i++) {
    const { projection } = await graph.syncProject(p);
    for (const [file,,,reads,writes] of scripts) {
      assert.deepEqual(projection.scriptAst[file]?.staticReads.slice().sort(), reads.slice().sort(), file);
      assert.deepEqual(projection.scriptAst[file]?.staticWrites.slice().sort(), writes.slice().sort(), file);
    }
    graph.invalidate(p.id);
  }
});

test('directory events invalidate a warm walk, honor ignores and release watchers on close', async t => {
  const p = await project(t);
  const changes = [];
  // Root, raw and its eight populated leaves fill the budget exactly.
  const graph = new WorkLayersService({ maxWatchDirectories: 10, onFilesChanged: id => changes.push(id),
    nativeSources: { claudeDir: path.join(p.root, 'no-c'), codexDir: path.join(p.root, 'no-x') } });
  t.after(() => graph.close());
  const raw = path.join(p.root, 'raw'), script = path.join(p.root, 'test.sh');
  await fs.mkdir(raw);
  const empty = path.join(p.root, 'empty');
  await fs.mkdir(empty);
  for (let j = 0; j < 8; j++) {
    const dir = path.join(raw, String(j));
    await fs.mkdir(dir);
    await Promise.all(Array.from({length:200}, (_, i) => fs.writeFile(path.join(dir, i+'.dat'), '1')));
  }
  await fs.writeFile(script, 'cat a.txt > out.txt');
  const { default: fsp } = await import('node:fs/promises');
  let stats = 0;
  const lstat = fsp.lstat;
  t.mock.method(fsp,'lstat', async function(file,...rest) {
    if (String(file).endsWith('.dat')) stats++;
    return lstat.call(fsp,file,...rest);
  });
  await graph.projection(p);
  const cold = stats;
  // macOS can deliver a batch of creates that preceded subscription. Let
  // the initial burst settle before measuring a genuinely quiet read.
  await new Promise(r => setTimeout(r, 400));
  const first = await graph.projection(p);
  changes.length = 0;
  stats = 0;
  const second = await graph.projection(p);
  t.diagnostic(JSON.stringify({cold, warm:stats}));
  assert.equal(first.revision, second.revision);
  assert.equal(cold, 1600);
  assert.equal(stats, 0);
  const waitEvent = async () => {
    for (let i=0; !changes.length && i<100; i++) await new Promise(r=>setTimeout(r,30));
    assert.ok(changes.includes(p.id), 'missing native directory notification');
    changes.length = 0;
  };
  await fs.writeFile(script, 'cat b.txt > out.txt');
  await waitEvent();
  assert.deepEqual((await graph.projection(p)).scriptAst['test.sh'].staticReads, ['b.txt']);
  await fs.writeFile(path.join(raw,'4','6.dat'), 'changed');
  await waitEvent();
  assert.equal((await graph.projection(p)).files.find(f=>f.path === 'raw/4/6.dat').bytes, 7);
  await fs.writeFile(path.join(p.root,'.rhoignore'),'raw/\n');
  await waitEvent();
  assert.ok(!(await graph.projection(p)).files.some(f=>f.path.startsWith('raw/')));
  // An empty leaf does not spend a watcher slot. Its first file must
  // still appear on the next read, even before any event arrives.
  await fs.writeFile(path.join(empty, 'first.sh'), 'cat first.csv > second.csv');
  assert.deepEqual((await graph.projection(p)).scriptAst['empty/first.sh'].staticReads, ['first.csv']);
  graph.closeProject(p.id);
  changes.length = 0;
  await fs.writeFile(script, 'cat c.txt > out.txt');
  await new Promise(r=>setTimeout(r,350));
  assert.deepEqual(changes, []);
});

test('a watch budget smaller than the project falls back to bounded observation', async t => {
  const p = await project(t);
  const graph = new WorkLayersService({ maxWatchDirectories: 1 });
  t.after(() => graph.close());
  await fs.mkdir(path.join(p.root, 'dir'));
  const f = path.join(p.root, 'dir', 'txt.sql');
  await fs.writeFile(f, "COPY x FROM 'A.csv';");
  await graph.projection(p);
  await fs.writeFile(f, "COPY x FROM 'B.csv';");
  assert.deepEqual((await graph.projection(p)).scriptAst['dir/txt.sql'].staticReads, ['B.csv']);
});

test('a native script edit wakes a subscribed graph without disclosing a filename in the event', async t => {
  const { RhoService } = await import('../dist/server.js');
  const { RhoClient } = await import('../dist/client.js');
  const base = await project(t);
  const service = await new RhoService({ root: base.root, stateDir: path.join(base.root,'state'), example: false, coreBinary: '/missing' }).start();
  const client = new RhoClient({ url: service.url, token: service.adminToken });
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(), 10000);
  try {
    const p = await client.call('project.create',{name:'Watching'});
    const read = () => client.call('project.graph.read', {projectId:p.id});
    await read();
    const { cursor } = await client.call('observation.snapshot', {projectId:p.id});
    const body = await client.events(p.id,cursor,controller.signal);
    await fs.writeFile(path.join(p.root,'local.sh'),'cat one.tsv > two.tsv');
    let text = '';
    for await (const bytes of body) {
      text += Buffer.from(bytes).toString('utf8');
      if (text.includes('event: project.files.changed')) break;
    }
    assert.match(text,/event: project.files.changed/);
    assert.doesNotMatch(text,/local\.sh/);
    assert.deepEqual((await read()).scriptAst['local.sh'].staticWrites,['two.tsv']);
  } finally {
    clearTimeout(timeout); controller.abort();
    await service.close({stopSessions:true});
  }
});
