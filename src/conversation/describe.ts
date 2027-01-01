import path from 'node:path';
import type { ConversationsPorts } from '../conversations.js';
import { type Live, blankSettings, type FileChange, type DescribeRequest } from '../conversation-types.js';
import { describeLimits, describable, fileFacts, raster, addSpend, figureContext, type MadeStep } from '../file-describer.js';
import { resolveDescribePolicy, type DescribePolicy } from '../agent-preferences.js';
import { compare, disk, readHead } from '../conversation-files.js';
import { projectNotesPath } from '../project-notes.js';
import { privateEvidencePath } from '../evidence-capture.js';
import { now } from '@rho-workspace/plugin-contracts';
import { generic } from '../agent-commands.js';
import { commandFiles } from '../work-graph.js';

// While a message runs, what each file it writes holds: facts as soon as the file rests, then
// the model's sentence. Checked again when the message ends; a sentence still being written
// then is kept when it arrives.
export function describe(this: Pick<ConversationsPorts, 'describeFile' | 'describing' | 'limits' | 'ports' | 'readSettings'>, live: Live, final = false): Promise<void> {
  if (!live.before) return Promise.resolve();
  if (live.describing) return live.describing;
  const { project } = live;
  live.describing = (async () => {
    // The person's switch & policy, read once per check: `facts-only` keeps deterministic byte facts
    // with zero background LLM spend; `on-turn-settle` keeps facts live and writes model sentences
    // once when the turn settles; `live` polls during the turn.
    const settings = await this.readSettings().catch(() => blankSettings());
    const customTimings = this.describing.everyMs < describeLimits.everyMs || this.describing.settleMs < describeLimits.settleMs;
    const policy = resolveDescribePolicy({
      settings: settings.describe,
      env: process.env,
      hasLiveBrowser: this.ports.hasLiveBrowser ? this.ports.hasLiveBrowser(project.id) : undefined,
      hasUiContext: Boolean(live.turn.uiContext),
      customTimings,
    });
    const changes = final ? live.turn.files?.changed ?? [] : compare(live.before!, await disk(project.root, this.limits.maxComparedFiles), this.limits.maxChangedFiles).changed;
    for (const change of changes) if (change.change !== 'removed' && change.modifiedAt) await this.describeFile(live, change, final, policy).catch(() => {});
  })().catch(() => {}).finally(() => { live.describing = undefined; });
  return live.describing;
}
export async function describeFile(this: Pick<ConversationsPorts,
    'describing' | 'limits' | 'madeContext' | 'ports' | 'schedule' | 'serial'
    | 'writing' | 'load' | 'write'>, live: Live, change: FileChange, final: boolean, policy: DescribePolicy) {
  const { project, conversation: c, turn } = live, file = change.path, limits = this.describing;
  if (!describable(file) || file === projectNotesPath || file.startsWith('@') || privateEvidencePath(file)) return;
  if (!final && Date.now() - Date.parse(change.modifiedAt!) < limits.settleMs) return;
  const records = turn.descriptions ??= [], key = project.id + '/' + c.id + '/' + turn.id + '/' + file;
  let record = records.find(d => d.path === file);
  if (!record && records.length >= limits.maxPerMessage) {
    if (!(live.uncounted ??= new Set()).has(file)) {
      if (live.uncounted.size >= this.limits.maxChangedFiles) {
        if (!turn.descriptionsPartial) { turn.descriptionsPartial = true; this.schedule(project, c); }
        return;
      }
      live.uncounted.add(file); turn.descriptionsOmitted = (turn.descriptionsOmitted ?? 0) + 1; this.schedule(project, c); }
    return;
  }
  const shown = (live.shown ??= new Map());
  if (!record || record.bytes !== change.bytes || record.modifiedAt !== change.modifiedAt || !shown.has(file)) {
    const read = await readHead(path.join(project.root, file), limits.maxFactBytes, limits.maxDigestBytes);
    if (!read) return;
    const facts = fileFacts(file, read.data, read.bytes);
    shown.set(file, { version: read.version, excerpt: facts.excerpt, textual: facts.textual });
    if (!record) { record = { path: file, version: read.version, bytes: read.bytes, modifiedAt: change.modifiedAt!, observedAt: now(), facts: facts.facts, sentence: null, state: 'facts' }; records.push(record); }
    else if (record.version !== read.version) {
      Object.assign(record, { version: read.version, bytes: read.bytes, observedAt: now(), facts: facts.facts });
      if (!this.writing.has(key)) { record.state = record.sentence?.facts === facts.facts ? 'described' : 'facts'; delete record.reason; }
    }
    record.modifiedAt = change.modifiedAt!;
    if (facts.partial) record.partial = true; else delete record.partial;
    this.schedule(project, c);
  }
  if (record.sentence && (record.sentence.version === record.version || record.sentence.facts === record.facts) || this.writing.has(key)) return;
  if (policy === 'on-turn-settle' && !final) return;
  const given = shown.get(file)!;
  const reason = policy === 'facts-only' ? 'Descriptions by a model are switched off or paused (facts-only policy); the facts are kept.'
    : c.backend === 'codex-acp' ? 'Descriptions are written with Claude Code; this session\'s Agent is Codex.'
    : generic(c.backend) ? 'Descriptions are written with Claude Code; this session\'s Agent is another ACP Agent.'
    : !this.ports.describe ? 'No model is set up to describe files.' : null;
  const keep = (why: string) => { if (record!.reason !== why) { record!.state = record!.sentence ? 'described' : 'facts'; record!.reason = why; this.schedule(project, c); } };
  if (reason) { keep(reason); return; }
  const asked = (live.asked ??= new Map()).get(file);
  if (!final && asked !== undefined && Date.now() - asked < limits.againMs) return;
  if ((live.calls ?? 0) >= limits.maxCalls) { keep('This message reached its model description limit (maxCalls); the facts are kept.'); return; }
  const model = turn.model ?? (typeof c.config?.model === 'string' ? c.config.model : null) ?? live.describer ?? null;
  let request: DescribeRequest = { path: file, facts: record.facts, request: turn.text, model, strategy: 'text', excerpt: given.excerpt }, version = given.version, why: string | undefined, from: string[] | undefined;
  // A figure: the image itself to a model that takes images, else what made it.
  const madeIt = async (because: string) => {
    const made = await this.madeContext(live, change);
    if (!made) return false;
    request = { ...request, strategy: 'context', image: undefined, context: made.context }; from = made.from; why = because;
    return true;
  };
  if (!given.textual) {
    const kind = raster(file), listed = model && this.ports.modelFacts ? await this.ports.modelFacts(model).catch(() => null) : null;
    const image = kind && listed?.images && !live.noImages ? await readHead(path.join(project.root, file), limits.maxImageBytes, limits.maxDigestBytes) : null;
    // Model lookup can span a rewrite. Let the next observation read fresh
    // facts, even when the replacement has the same size and timestamp.
    if (image && (!image.bytes || image.version !== given.version)) {
      shown.delete(file);
      return;
    }
    if (image && image.bytes <= limits.maxImageBytes) { request = { ...request, strategy: 'image', image: { mediaType: kind!, data: image.data } }; version = image.version; }
    else if (!await madeIt(!kind ? 'Only PNG, JPEG, GIF and WebP figures are sent as images.' : live.noImages ?? (!model ? 'The conversation names no model to look up.'
      : !listed ? `models.dev does not list ${model}.` : !listed.images ? `models.dev lists ${listed.listed} as taking text only.` : 'The image is larger than maxImageBytes.'))) {
      keep('Nothing in the record shows what made this figure, and it is not sent as an image; its facts are kept.'); return;
    }
  }
  live.calls = (live.calls ?? 0) + 1; live.asked.set(file, Date.now()); this.writing.add(key);
  const described = record, facts = record.facts;
  described.state = 'describing'; delete described.reason; this.schedule(project, c);
  const ask = () => this.serial('describe:' + project.id, () => this.ports.describe!(project, request));
  void ask().catch(async error => {
    // A model that did not take the image is given what made the figure, once; its other
    // figures in this message are not sent as images again.
    if (request.strategy !== 'image') throw error;
    const message = error instanceof Error ? error.message : 'unknown error';
    live.noImages = 'The model did not take an image earlier in this message: ' + message;
    turn.descriptionSpend = addSpend(turn.descriptionSpend, null);
    if (!await madeIt('The model did not take the image: ' + message) || (live.calls ?? 0) >= limits.maxCalls) throw error;
    live.calls = (live.calls ?? 0) + 1; version = given.version;
    return ask();
  })
    .then(said => {
      described.sentence = { text: said.text, version, model: said.model, at: now(), facts, strategy: request.strategy, ...(from ? { from } : {}), ...(why ? { why } : {}), cost: said.cost };
      described.state = 'described'; delete described.reason;
      turn.descriptionSpend = addSpend(turn.descriptionSpend, said.cost);
      if (!model && said.model) live.describer = said.model;
    }, error => {
      described.state = 'failed'; described.reason = error instanceof Error ? error.message : 'The description could not be written.';
      turn.descriptionSpend = addSpend(turn.descriptionSpend, null);
    })
    .finally(async () => {
      try {
        if (turn.state === 'running') { this.schedule(project, c); return; }
        // A delayed answer can outlive the driver and its mutable window.
        // Patch the original observation only. Never overwrite later decisions.
        await this.serial(project.id, async () => {
          let current = await this.load(project, c.id, true);
          if (!current.turns.some(t => t.id === turn.id)) current = await this.load(project, c.id);
          const index = current.turns.findIndex(t => t.id === turn.id && t.requestDigest === turn.requestDigest);
          const target = current.turns[index];
          const match = target?.descriptions?.find(d => d.path === file && d.version === described.version);
          if (!target || !match || (match !== described && match.state !== 'describing')) return;
          if (match !== described) {
            Object.assign(match, described);
            target.descriptionSpend = turn.descriptionSpend;
          }
          await this.write(project, current, index);
        });
      } finally { this.writing.delete(key); }
    }).catch(() => { /* Missing or unconfirmed descriptions remain unknown. */ });
}
// What made a figure, from this message's steps and the scripts its command ran.
export function madeContext(live: Live, change: FileChange) {
  return figureContext(change.path, change.modifiedAt!, live.turn.steps as MadeStep[], async (file, maxBytes) => {
    const read = await readHead(path.join(live.project.root, file), maxBytes, maxBytes);
    return read && read.bytes <= maxBytes ? read.data.toString('utf8') : null;
  }, command => commandFiles(command, live.project));
}
