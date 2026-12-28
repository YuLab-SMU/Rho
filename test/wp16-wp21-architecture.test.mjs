import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { WorkLayersService } from '../dist/graph/service.js';
import { profileTabularFile, profileXlsxFile } from '../dist/graph/table-profile.js';
import { notesInstructions, projectNotesPath } from '../dist/project-notes.js';

const agentRequire = createRequire(import.meta.resolve('@rho-workspace/plugin-agent'));
const { Client } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/index.js')));
const { StdioClientTransport } = await import(pathToFileURL(agentRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js')));

async function connectMcp(file, env = {}) {
  const client = new Client({ name: 'wp16-21-test', version: '1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(import.meta.resolve('@rho-workspace/plugin-agent/mcp'))],
    env: { PATH: process.env.PATH, RHO_AGENT_CONNECTION: file, ...env },
    stderr: 'pipe',
  });
  transport.stderr.resume();
  await client.connect(transport);
  return client;
}

async function mcpCall(client, name, args) {
  const reply = await client.callTool({ name, arguments: args });
  return JSON.parse(reply.content[0].text);
}

// Build a minimal valid .xlsx (ZIP with stored/deflated OOXML entries) using pure Node zlib.
function buildMinimalXlsx(sheets) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const shared = [];
  const ssIndex = (s) => {
    let idx = shared.indexOf(s);
    if (idx < 0) { idx = shared.length; shared.push(s); }
    return idx;
  };
  const files = [];
  const wbSheets = [];
  const rels = [];
  sheets.forEach((sh, i) => {
    const n = i + 1;
    wbSheets.push(`<sheet name="${sh.name}" sheetId="${n}" r:id="rId${n}"/>`);
    rels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`);
    const cells = sh.headers.map((h, ci) => `<c r="${String.fromCharCode(65 + ci)}1" t="s"><v>${ssIndex(h)}</v></c>`).join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="${sh.dimension}"/><sheetData><row r="1">${cells}</row></sheetData></worksheet>`;
    files.push({ name: `xl/worksheets/sheet${n}.xml`, data: Buffer.from(xml, 'utf8') });
  });
  const wbXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wbSheets.join('')}</sheets></workbook>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`;
  const ssXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared.map(s => `<si><t>${s}</t></si>`).join('')}</sst>`;
  files.push(
    { name: 'xl/workbook.xml', data: Buffer.from(wbXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(relsXml, 'utf8') },
    { name: 'xl/sharedStrings.xml', data: Buffer.from(ssXml, 'utf8') },
  );

  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const comp = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(f.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(f.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('WP16 + WP17 + WP20 + WP21: zero-hash auto-resolve MCP, zero-read atomic notes.append + replies + dirty buffer respect, .rho/.ignore & MCP instructions parity', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp16-21-'));
  const stateDir = path.join(root, 'state');
  const service = await new RhoService({ root, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let client;
  let silentClient;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.create', { name: 'wp16-21-demo' });

    // WP20: `.rho/.ignore` and `.rho/.rgignore` exist automatically upon project acquisition.
    assert.equal(await fs.readFile(path.join(proj.root, '.rho', '.ignore'), 'utf8'), '*\n');
    assert.equal(await fs.readFile(path.join(proj.root, '.rho', '.rgignore'), 'utf8'), '*\n');

    // Seed a registered table and an open handed-off sticky note.
    const csvPath = path.join(proj.root, 'results', 'cohort.csv');
    await fs.mkdir(path.dirname(csvPath), { recursive: true });
    const csvBody = 'sample_id,score\ns1,10.5\ns2,20.2\n';
    await fs.writeFile(csvPath, csvBody);
    const reg = await admin.call('resource.register', {
      projectId: proj.id,
      expectedDigest: createHash('sha256').update(csvBody).digest('hex'),
      declaration: {
        path: 'results/cohort.csv',
        kind: 'table',
        format: {
          encoding: 'csv',
          key: { column: 'sample_id', namespace: 'samples' },
          columns: [
            { name: 'sample_id', type: 'string', nullValues: [] },
            { name: 'score', type: 'number', nullValues: [] },
          ],
        },
      },
    });
    const note = await admin.call('annotation.create', {
      projectId: proj.id,
      annotationId: 'note-wp17',
      expectedVersion: 0,
      changeId: 'create-note-wp17',
      text: 'Verify cohort score and record summary.',
      anchor: { kind: 'table', resource: { id: reg.id, version: reg.version }, path: 'results/cohort.csv', entities: ['s1'] },
    });
    await admin.call('annotation.update', {
      projectId: proj.id,
      annotationId: 'note-wp17',
      expectedVersion: note.version,
      changeId: 'handoff-wp17',
      handoff: { targetConversationId: null },
    });

    const connFile = path.join(stateDir, 'agent-wp16.json');
    await service.agentConnection(proj.id, 'codex-ext', connFile, undefined, undefined, 'layered-business', { label: 'Codex CLI', conversationId: 'c-wp17' });

    // WP21: External/Codex MCP client receives `<rho_work_state_digest>` automatically in InitializeResult.instructions!
    client = await connectMcp(connFile);
    const instructions = client.getInstructions();
    assert.ok(instructions && instructions.includes('<rho_work_state_digest'), `expected digest in MCP instructions, got: ${instructions}`);
    assert.ok(instructions.includes('note-wp17'), 'digest includes open sticky note');
    assert.ok(instructions.includes('sample_id=s1') && instructions.includes('score=10.5'), `digest includes bound table rowPreview:\n${instructions}`);
    assert.ok(!/[a-f0-9]{64}/.test(instructions), 'digest must never print raw 64-hex contractRef hashes');

    // WP21: Claude-ACP with SessionStart hook sets RHO_MCP_OMIT_INSTRUCTIONS=1 to avoid duplicate digest injection.
    silentClient = await connectMcp(connFile, { RHO_MCP_OMIT_INSTRUCTIONS: '1' });
    assert.equal(silentClient.getInstructions(), undefined);

    // WP16: Uncached authorized `project.paths` and `resource.list({})` (optional operationId) succeed in 1 step WITHOUT prior rho_index / rho_resolve or contractRef!
    const pathsRes = await mcpCall(client, 'rho_call', { operation: 'project.paths', input: {} });
    assert.equal(pathsRes.ok, true, JSON.stringify(pathsRes));
    assert.equal(pathsRes.value.root, proj.root);
    const listAllRes = await mcpCall(client, 'rho_call', { operation: 'resource.list', input: {} });
    assert.equal(listAllRes.ok, true, JSON.stringify(listAllRes));
    assert.ok(listAllRes.value.resources.some(r => r.id === reg.id), 'resource.list({}) returns project registered resources');

    // WP16: `data.page` accepts concise `resource: "<id>@<ver>"` shorthand, heals a neighboring cached contractRef, AND strips leaked contractRef from `input`.
    const idxPaths = await mcpCall(client, 'rho_index', { search: 'project.paths' });
    const pathsRef = idxPaths.value.entries.find(e => e.id === 'project.paths').contractRef;
    const pageRes = await mcpCall(client, 'rho_call', {
      operation: 'data.page',
      contractRef: pathsRef,
      input: { resource: `${reg.id}@${reg.version}`, contractRef: pathsRef },
    });
    assert.equal(pageRes.ok, true, JSON.stringify(pageRes));
    assert.equal(pageRes.value.rows.length, 2);

    // WP17: Zero-read atomic `notes.append` creates project-notes.md AND replies to `note-wp17` in ONE single call!
    const notesRequest = {
      operation: 'notes.append',
      input: {
        changeId: 'handoff-call-1',
        title: 'Cohort score verification',
        sections: {
          question: 'Verify s1 and s2 scores.',
          keyResults: '- Verified 2 samples in [results/cohort.csv](results/cohort.csv) `[N=2, filter=none]`.',
          files: '- [results/cohort.csv](results/cohort.csv) — verified scores',
        },
        replies: [{ annotationId: 'note-wp17', expectedVersion: 2, text: 'Verified s1=10.5 and s2=20.2.' }],
      },
    };
    const failedBatch = await mcpCall(client, 'rho_call', {
      operation: 'notes.append',
      input: { ...notesRequest.input, replies: [
        ...notesRequest.input.replies, { annotationId: 'missing-thread', expectedVersion: 1, text: 'Check result' },
      ] },
    });
    assert.equal(failedBatch.ok, false);
    await assert.rejects(fs.readFile(path.join(proj.root, projectNotesPath)), { code: 'ENOENT' });
    const append1 = await mcpCall(client, 'rho_call', notesRequest);
    assert.equal(append1.ok, true, JSON.stringify(append1));
    assert.equal(append1.value.action, 'created');
    assert.equal(append1.value.savedToDisk, true);
    assert.equal(append1.value.bufferDirty, false);
    assert.equal(append1.value.replies.length, 1);
    assert.equal(append1.value.replies[0].version, 3);
    const diskNotes = await fs.readFile(path.join(proj.root, projectNotesPath), 'utf8');
    assert.match(diskNotes, /## Cohort score verification/);
    assert.match(diskNotes, /<!-- rho:session c-wp17 -->/);

    // WP17: Retrying `notes.append` with the same changeId is idempotent and does NOT duplicate sections.
    const changedRetry = await mcpCall(client, 'rho_call', {
      operation: 'notes.append',
      input: { changeId: 'handoff-call-1', title: 'Cohort score verification', sections: { question: 'Verify s1 and s2 scores.' } },
    });
    assert.equal(changedRetry.ok, false);
    const appendDup = await mcpCall(client, 'rho_call', notesRequest);
    assert.equal(appendDup.ok, true, JSON.stringify(appendDup));
    assert.equal(appendDup.value.action, 'idempotent');

    // WP17: Human unsaved draft in shared `Documents` buffer is strictly preserved when Agent calls `notes.append`!
    const docOpen = await admin.call('document.open', { projectId: proj.id, path: projectNotesPath });
    const humanEdit = await admin.call('document.edit', {
      projectId: proj.id,
      documentId: docOpen.id,
      expectedVersion: docOpen.version,
      undoGroup: 'human-draft',
      edits: [
        { from: 0, to: 0, insert: '<!-- human draft note -->\n' },
        { from: docOpen.content.length, to: docOpen.content.length, insert: '\nManual margin note\n' },
      ],
    });
    assert.equal(humanEdit.dirty, true);

    const appendWhileDirty = await mcpCall(client, 'rho_call', {
      operation: 'notes.append',
      input: {
        changeId: 'handoff-call-2',
        title: 'Cohort score verification (updated)',
        sections: { keyResults: '- Updated verified finding in [results/cohort.csv](results/cohort.csv).' },
      },
    });
    assert.equal(appendWhileDirty.ok, true, JSON.stringify(appendWhileDirty));
    assert.equal(appendWhileDirty.value.action, 'updated');
    assert.equal(appendWhileDirty.value.savedToDisk, false, 'must NOT overwrite disk while human has unsaved draft');
    assert.equal(appendWhileDirty.value.bufferDirty, true);
    const liveDoc = await admin.call('document.read', { projectId: proj.id, documentId: docOpen.id });
    assert.ok(liveDoc.content.includes('<!-- human draft note -->'), 'human unsaved draft preserved');
    assert.ok(liveDoc.content.includes('Cohort score verification (updated)'), 'agent section updated in place');

    // WP17: Prompt instructions stay compact <= 2.6 KB with zero raw 64-hex hashes.
    const compact = notesInstructions('c-wp17', { notebook: true, workGraph: true, preseededContracts: { 'annotation.reply': 'a'.repeat(64), 'action.lookup': 'b'.repeat(64), 'data.page': 'c'.repeat(64) } });
    assert.ok(Buffer.byteLength(compact) <= 2600, `notesInstructions exceeded 2.6 KB: ${Buffer.byteLength(compact)}`);
    assert.ok(!/[a-f0-9]{64}/.test(compact));

    // RC2: `notes.append` tolerates English heading keys ("Question", "Data & method", "Choices") & string/array sections,
    // and `rho_call` safely infers unambiguous `annotation.reply` when both operation & contractRef are omitted (even with stray `event`).
    const engNotes = await mcpCall(client, 'rho_call', {
      operation: 'notes.append',
      input: {
        title: 'English heading tolerance check',
        sections: {
          Question: 'Check tolerance.',
          'Data & method': ['- Loaded cohort.csv', '- Verified score'],
          Choices: 'Keep all rows.',
          'Custom Extra': 'Extra note line.',
        },
      },
    });
    assert.equal(engNotes.ok, true, JSON.stringify(engNotes));
    const afterRepeat = await admin.call('document.read', { projectId: proj.id, documentId: docOpen.id });
    assert.ok(afterRepeat.content.includes('Manual margin note'));
    assert.equal(await fs.readFile(path.join(proj.root, projectNotesPath), 'utf8'), diskNotes);

    const inferredReply = await mcpCall(client, 'rho_call', {
      event: 'reply',
      input: {
        annotationId: 'note-wp17',
        expectedVersion: 3,
        text: 'Follow-up reply inferred without explicit operation.',
      },
    });
    assert.equal(inferredReply.ok, true, JSON.stringify(inferredReply));
    assert.equal(inferredReply.value.version, 4);
  } finally {
    await client?.close().catch(() => {});
    await silentClient?.close().catch(() => {});
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('WP18 + WP19: cold CSV subset cohort warning, pure-Node .xlsx manifest & first-class rho_kernel_run', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp18-19-'));
  const svc = new WorkLayersService({ nativeSources: { claudeDir: path.join(dir, 'no-c'), codexDir: path.join(dir, 'no-x') } });
  try {
    // 1. WP18: Raw DM.csv (50 subjects) -> derived stage1_subset.csv (15 subjects, 30%, stale=false).
    const rawRows = ['USUBJID,ARM,AGE', ...Array.from({ length: 50 }, (_, i) => `SUBJ-${i + 1},TRT,${30 + i}`)].join('\n') + '\n';
    const subRows = ['USUBJID,SEVERITY', ...Array.from({ length: 15 }, (_, i) => `SUBJ-${i + 1},MILD`)].join('\n') + '\n';
    await fs.writeFile(path.join(dir, 'DM.csv'), rawRows);
    await fs.writeFile(path.join(dir, 'stage1_subset.csv'), subRows);
    await fs.writeFile(path.join(dir, 'stage1.R'), 'dm <- read.csv("DM.csv")\nwrite.csv(head(dm, 15), "stage1_subset.csv")\n');

    const rawProf = await profileTabularFile(path.join(dir, 'DM.csv'), 'DM.csv');
    assert.equal(rawProf.rowCount, 50);
    assert.equal(rawProf.colCount, 3);
    assert.equal(rawProf.keyColumn, 'USUBJID');
    assert.equal(rawProf.distinctKeys, 50);

    // 2. WP19: Cold pure-Node `.xlsx` workbook profiler with 3 workbooks (no Python/R wakeup).
    await fs.mkdir(path.join(dir, 'workbooks'), { recursive: true });
    const xlsxBuf = buildMinimalXlsx([
      { name: 'Variants', dimension: 'A1:D120', headers: ['SampleID', 'Gene', 'VAF', 'Impact'] },
      { name: 'Summary', dimension: 'A1:B20', headers: ['Metric', 'Value'] },
    ]);
    for (const n of ['s1.xlsx', 's2.xlsx', 's3.xlsx']) {
      await fs.writeFile(path.join(dir, 'workbooks', n), xlsxBuf);
    }
    const wbProf = await profileXlsxFile(path.join(dir, 'workbooks', 's1.xlsx'), 'workbooks/s1.xlsx');
    assert.equal(wbProf.sheetCount, 2);
    assert.equal(wbProf.sheets[0].name, 'Variants');
    assert.equal(wbProf.sheets[0].dimension, 'A1:D120');
    assert.deepEqual(wbProf.sheets[0].headers, ['SampleID', 'Gene', 'VAF', 'Impact']);

    const iso = (s) => new Date(Date.UTC(2026, 11, 13, 0, 0, s)).toISOString();
    const conv = {
      id: 'c-s1',
      title: 'Stage 1 filtering',
      agent: 'Claude Code',
      principal: 'agent:1',
      sessionId: null,
      trashed: false,
      turns: [{
        id: 't1', by: 'local', text: 'Filter mild severity subjects.', sentAt: iso(1), startedAt: iso(1), endedAt: iso(10), state: 'completed', model: 'test',
        steps: [
          { kind: 'tool', id: 's1', tool: 'Write', at: iso(3), detail: 'stage1.R', outcome: 'returned' },
          { kind: 'tool', id: 's2', tool: 'Bash', at: iso(6), detail: 'Rscript stage1.R', outcome: 'returned', exitCode: 0 },
        ],
        files: {
          changed: [
            { path: 'stage1.R', change: 'added', modifiedAt: iso(3), bytes: 60 },
            { path: 'stage1_subset.csv', change: 'added', modifiedAt: iso(6), bytes: subRows.length },
          ],
          omitted: 0, partial: false,
        },
      }],
    };

    const dig = await svc.digest({ id: 'p-wp18', name: 'wp18-cohort', root: dir }, 420, { readConversations: async () => [conv] });
    assert.equal(dig.hasPriorWork, true);
    assert.match(dig.digest, /stage1_subset\.csv \(15x2\)/);
    assert.match(dig.digest, /SUBSET: stage1_subset\.csv \(15r vs raw DM\.csv 50r, 30%/);
    assert.match(dig.digest, /WORKBOOKS \(3 \.xlsx\):.*Variants\(A1:D120\).*SampleID.*rho_kernel_run/);

    const sup = await svc.read({ id: 'p-wp18', name: 'wp18-cohort', root: dir }, { mode: 'support', path: 'stage1_subset.csv' }, { readConversations: async () => [conv] });
    assert.ok(Array.isArray(sup.subsetWarnings) && sup.subsetWarnings.length === 1);
    assert.equal(sup.subsetWarnings[0].parentPath, 'DM.csv');
    assert.equal(sup.subsetWarnings[0].retentionPct, 30);
    assert.match(sup.topology, /scope-subset: stage1_subset\.csv has 15 rows \(30% of upstream DM\.csv 50 rows/);
  } finally {
    svc.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('WP19: first-class rho_kernel_run executes persistent Python cells with auto changeId and inline stdout', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-wp19-kr-'));
  const stateDir = path.join(root, 'state');
  const service = await new RhoService({ root, stateDir, coreBinary: '/missing', rscript: '/missing', example: false }).start();
  let client;
  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.create', { name: 'wp19-kernel' });
    const connFile = path.join(stateDir, 'agent-kr.json');
    await service.agentConnection(proj.id, 'kr-agent', connFile);
    client = await connectMcp(connFile, { RHO_MCP_OMIT_INSTRUCTIONS: '1' });

    const listed = await client.listTools();
    assert.ok(listed.tools.some(t => t.name === 'rho_kernel_run'), 'rho_kernel_run is exposed as top-level MCP tool');

    // Cell 1: omit changeId, verify inline stdout!
    const r1 = await mcpCall(client, 'rho_kernel_run', { language: 'python', code: 'x = 21 * 2\nprint(f"VAL={x}")' });
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(r1.value.state, 'done');
    assert.match(r1.value.output, /VAL=42/);

    // Cell 2: reuses persistent RAM variable `x` from Cell 1!
    const r2 = await mcpCall(client, 'rho_kernel_run', { language: 'python', code: 'print(f"NEXT={x + 1}")' });
    assert.equal(r2.ok, true, JSON.stringify(r2));
    assert.match(r2.value.output, /NEXT=43/);

    // Cell 3: Python runtime error returns `state: "error"` with `isError: false` (RPC succeeded; not an MCP protocol fault).
    const rawErr = await client.callTool({ name: 'rho_kernel_run', arguments: { language: 'python', code: '1 / 0' } });
    assert.equal(rawErr.isError, false);
    const parsedErr = JSON.parse(rawErr.content[0].text);
    assert.equal(parsedErr.ok, true);
    assert.equal(parsedErr.value.state, 'error');
  } finally {
    await client?.close().catch(() => {});
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('XLSX profiling decodes XML entities exactly once in sheet names and shared strings', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rho-literal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'literal.xlsx');
  await fs.writeFile(file, buildMinimalXlsx([{
    name: 'A &amp;lt; B', dimension: 'A1:F2',
    headers: ['A &amp;lt; B', 'P &amp;amp; Q', 'Rate &amp; unit', 'X &lt; 2', '&amp;#38;', '&#x4E2D;&#25991;'],
  }]));
  const sheet = (await profileXlsxFile(file, 'literal.xlsx')).sheets[0];
  assert.deepEqual(sheet.headers, ['A &lt; B', 'P &amp; Q', 'Rate & unit', 'X < 2', '&#38;', '中文']);
  assert.equal(sheet.name, 'A &lt; B');
});
