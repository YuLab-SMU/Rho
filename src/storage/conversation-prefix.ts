import type { Conversation } from '../conversation-types.js';

// Retained only on mutable suffixes. A page returned to a reader never
// implicitly becomes a writable conversation, even if it includes the end.
export interface Prefix {
  count: number; bytes: number; costUsd: number | null; model: string | null; goal: string;
}
const prefixes = new WeakMap<Conversation, Prefix>();
export const prefixOf = (c: Conversation) => prefixes.get(c);
export const firstPosition = (c: Conversation) => prefixOf(c)?.count ?? 0;
export const countTurns = (c: Conversation) => firstPosition(c) + c.turns.length;
export function setPrefix(c: Conversation, value?: Prefix) {
  if (value) prefixes.set(c, value);
  else prefixes.delete(c);
}
