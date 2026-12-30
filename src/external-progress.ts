// Durable assignment evidence is shared by the project rail, session list and live UI.
// A tool receipt (including a successful read) says nothing about work still in flight.
export interface AssignmentNote {
  annotationId?: string;
  status?: string;
  intent?: string;
  anchor?: { kind?: string; path?: string; documentId?: string; resource?: { id?: string; version?: string } };
  source?: { path?: string; resource?: { id?: string; version?: string }; metadata?: { path?: string } };
  reads?: ReadonlyArray<{ principal?: string; at?: string; versionRead?: number }>;
  receipts?: ReadonlyArray<{ author?: string; at?: string; version?: number }>;
  claim?: { principal?: string; expiresAt?: string; workspaceId?: string; claimedAt?: string; label?: string } | null;
  messages?: ReadonlyArray<{ id?: string; author?: string; at?: string; draft?: { text?: string } }>;
}

export interface AssignmentMap {
  vocabulary?: { states: Record<string, { role?: string }> };
  items?: ReadonlyArray<{ id?: string; title?: string; label?: string; state?: string; status?: string; author?: string; updatedBy?: string }>;
}

export interface WorkspaceParticipation {
  compositionId: string;
  author?: string;
  createdBy?: string | null;
  createdAt?: string;
  acknowledgedAt?: string;
  collaborators?: ReadonlyArray<{ principal: string; lastAt?: string }>;
}

/** Use each participant's own receipt. Another editor touching a workspace must
 * neither take it away from its creator nor move the creator's session clock. */
export function latestParticipation<T extends WorkspaceParticipation>(workspaces: readonly T[]) {
  const latest = new Map<string, { workspace: T; at: string }>();
  for (const workspace of workspaces) {
    const record = (principal?: string | null, at = '') => {
      if (!principal || (latest.get(principal)?.at ?? '') > at) return;
      latest.set(principal, { workspace, at });
    };
    record(workspace.createdBy, workspace.createdAt ?? (!workspace.author ? workspace.acknowledgedAt : undefined));
    record(workspace.author, workspace.acknowledgedAt);
    for (const c of workspace.collaborators ?? []) record(c.principal, c.lastAt);
  }
  return latest;
}

export function activeAssignments(notes: readonly AssignmentNote[], tasks: AssignmentMap | null | undefined, now: number) {
  const claims = new Map<string, AssignmentNote>();
  const declared = new Map<string, string>();
  for (const thread of notes) {
    const { principal, expiresAt } = thread.claim ?? {};
    if (principal && thread.status !== 'resolved' && expiresAt && Date.parse(expiresAt) > now) claims.set(principal, thread);
  }
  for (const item of tasks?.items ?? []) {
    const who = item.updatedBy ?? item.author;
    if (!who) continue;
    const state = item.state ?? item.status ?? '';
    const role = tasks?.vocabulary?.states[state]?.role;
    if (role ? role === 'working' : /^(?:in[-_\s]?progress|running|active|working|doing|current)$/i.test(state)) {
      declared.set(who, (item.title || item.label || item.id || state).trim());
    }
  }
  return { claims, declared };
}
