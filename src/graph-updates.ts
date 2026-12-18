import { askedAbout, plainAsk } from './asking.js';
import type { GraphTurn } from './work-graph.js';
import { ancestors, type WorkLayers, type Touch } from './work-layers.js';

// A conversation read and a project read race independently. Never roll back a
// terminal turn, overwrite richer projection fields, or join two actors by time.
export function withActiveTurn(turns: GraphTurn[], active?: GraphTurn): GraphTurn[] {
  if (!active || active.turn.state !== 'running' || active.external) return turns;
  const index = turns.findIndex(t => t.conversationId === active.conversationId && t.turn.id === active.turn.id);
  if (index < 0) {
    if (turns.some(t => t.conversationId === active.conversationId && Date.parse(t.turn.sentAt) >= Date.parse(active.turn.sentAt))) return turns;
    return [...turns, active];
  }
  const old = turns[index], a = active.turn.steps, b = old.turn.steps;
  if (old.turn.state !== 'running' || a.length < b.length) return turns;
  if (a.length === b.length) {
    const next = a.at(-1), prior = b.at(-1);
    if (next?.kind !== 'text' || prior?.kind !== 'text' || next.id !== prior.id ||
        !next.text?.startsWith(prior.text ?? '') || next.text === prior.text) return turns;
  }
  const merged = turns.slice();
  merged[index] = { ...old, turn: { ...old.turn, steps: a }, observation: active.observation ?? old.observation };
  return merged;
}

export interface GraphUpdate {
  id: string; turn: string; line: string; at: number; agent: string;
  kind: 'Question' | 'Update' | 'Reply' | 'Error' | 'Refused' | 'Unknown' | 'Failed';
  text: string; mentioned: string[]; changed: string[];
}

const status = (outcome?: string) => outcome === 'rejected' ? 'Refused' : outcome === 'unknown' ? 'Unknown' : 'Failed';

// Every stop comes from a real message or failed step. Disk changes are a
// separate, turn-local time interval, never a list of supporting evidence.
export function graphUpdates(layers: WorkLayers) {
  const updates: GraphUpdate[] = [];
  const activity = new Map<string, Touch[]>();
  for (const touch of layers.touches) {
    const turn = layers.nodes.get(touch.work)?.turn;
    if (!turn) continue;
    const list = activity.get(turn) ?? [];
    list.push(touch);
    activity.set(turn, list);
  }
  for (const ask of layers.nodes.values()) {
    if (ask.level !== 'ask' || ask.person || ask.terminal || !ask.turn) continue;
    const turn = ask.turn, line = ancestors(layers, ask.id).find(id => layers.nodes.get(id)?.level === 'line');
    if (!line) continue;
    const touches = (activity.get(turn) ?? []).sort((a, b) => a.at - b.at);
    const files = new Set(touches.map(t => t.path)), names = new Map<string, string | null>();
    for (const path of files) {
      const name = path.split('/').at(-1)!;
      names.set(name, names.has(name) ? null : path);
    }
    const steps = ask.children.flatMap(id => layers.nodes.get(id)!.children.map(s => layers.nodes.get(s)!));
    const last = steps.at(-1);
    let pos = 0;
    const add = (id: string, at: number, kind: GraphUpdate['kind'], text: string) => {
      const mentioned = new Set<string>(), changed = new Set<string>();
      // A bare filename must be unambiguous within this turn. Do not match
      // substrings (eg. a.csv inside data.csv) or invent paths from prose.
      for (const word of text.match(/[^\s`"'()<>\[\]{}，。；：！？、]+/gu) ?? []) {
        const token = word.replace(/[.,;:!?#]+$/, '').replace(/^\.\//, '');
        const path = files.has(token) ? token : names.get(token);
        if (path) mentioned.add(path);
      }
      while (pos < touches.length && touches[pos].at <= at) {
        const t = touches[pos++];
        if (t.makes && t.at >= ask.start && t.verb !== 'reported' && t.basis !== 'named') changed.add(t.path);
      }
      for (const p of mentioned) changed.delete(p);
      updates.push({ id, turn, line, at, agent: ask.agent ?? 'Agent', kind, text, mentioned: [...mentioned], changed: [...changed] });
    };
    add(ask.id, ask.start, 'Question', plainAsk(askedAbout(ask.text ?? '').question) || ask.title);
    for (const step of steps) {
      if (step.action === 'say' && step.record?.text?.trim()) {
        add(step.id, step.end, step === last && ask.state === 'completed' ? 'Reply' : 'Update', step.record.text);
      } else if (step.failed || step.action === 'error') {
        add(step.id, step.end, step.action === 'error' ? 'Error' : status(step.outcome), step.record?.text || step.said || step.title);
      }
    }
  }
  return updates.sort((a, b) => a.at - b.at);
}
