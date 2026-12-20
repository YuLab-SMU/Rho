// The session assigned by a driver, or the native session explicitly
// continued in place. Display labels and user-defined ACP names prove neither.
// The record stores copy + sessionId, its listed summary stores copyOf.
export function sessionProducer(c: {
  client?: string;
  sessionId?: string | null;
  origin?: { producer: string; sessionId?: string; copy?: boolean; copyOf?: string; mode?: string } | null;
}): string | null {
  const { origin, sessionId } = c;
  if (!sessionId) return null;
  const client = c.client === 'codex' || c.client === 'claude-code' ? c.client : null;
  if (!origin) return client;
  if (origin.copy || origin.copyOf || origin.mode === 'context-fork') {
    // A copy may subsequently acquire its own driver session.
    const original = origin.copyOf ?? origin.sessionId;
    return original && original !== sessionId ? client : null;
  }
  if (origin.sessionId && origin.sessionId !== sessionId) return null;
  if (client && client !== origin.producer) return null;
  return origin.producer || null;
}
