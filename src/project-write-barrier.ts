import { requireThat } from '@rho-workspace/plugin-contracts';

// Single project-level write barrier shared between `RhoService` and `Conversations`.
// Serializes mutations per key within a bounded queue depth, tracks `restoringProjects` and
// monotonic `workspaceEpoch` across both service routes and background conversation flushes,
// and lets `workspace.restore` drain in-flight project queues before mutating disk state.
export class ProjectWriteBarrier {
  private queues = new Map<string, Promise<unknown>>();
  private queued = new Map<string, number>();
  private restoringProjects = new Set<string>();
  private workspaceEpochs = new Map<string, number>();

  epoch(projectId: string): number {
    return this.workspaceEpochs.get(projectId) ?? 0;
  }

  isRestoring(projectId: string): boolean {
    return this.restoringProjects.has(projectId);
  }

  beginRestore(projectId: string): number {
    const arrivalEpoch = this.epoch(projectId);
    requireThat(
      !this.restoringProjects.has(projectId),
      'conflict',
      'A workspace restore is already in progress for this project.',
      { reason: 'restore_in_progress', projectId, workspaceEpoch: arrivalEpoch },
    );
    this.restoringProjects.add(projectId);
    return arrivalEpoch;
  }

  commitRestoreEpoch(projectId: string): number {
    const next = this.epoch(projectId) + 1;
    this.workspaceEpochs.set(projectId, next);
    return next;
  }

  endRestore(projectId: string): void {
    this.restoringProjects.delete(projectId);
  }

  assertWritable(projectId: string, arrivalEpoch?: number): void {
    const currentEpoch = this.epoch(projectId);
    if (this.restoringProjects.has(projectId)) {
      requireThat(
        false,
        'conflict',
        'Workspace restore is in progress for this project. Wait for restore to finish and re-read state before writing.',
        { reason: 'restore_in_progress', projectId, workspaceEpoch: currentEpoch },
      );
    }
    if (arrivalEpoch !== undefined && currentEpoch !== arrivalEpoch) {
      requireThat(
        false,
        'conflict',
        'Workspace was restored while this write was queued. Read the restored workspace state before writing again.',
        { reason: 'workspace_epoch_changed', projectId, arrivalEpoch, workspaceEpoch: currentEpoch },
      );
    }
  }

  async serial<T>(key: string, execute: () => Promise<T>, options: { maxQueue?: number } = {}): Promise<T> {
    if (options.maxQueue !== undefined) {
      const count = this.queued.get(key) ?? 0;
      requireThat(
        count < options.maxQueue,
        'limit',
        'Project request queue is full; retain the original operation identity.',
        { limit: 'maxQueue', maximum: options.maxQueue },
      );
      this.queued.set(key, count + 1);
    }
    let task!: Promise<T>;
    task = (this.queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(execute)
      .finally(() => {
        if (options.maxQueue !== undefined) {
          const left = (this.queued.get(key) ?? 1) - 1;
          if (left <= 0) this.queued.delete(key);
          else this.queued.set(key, left);
        }
        if (this.queues.get(key) === task) this.queues.delete(key);
      });
    this.queues.set(key, task);
    return task;
  }

  // Drains all active queue keys matching a prefix (e.g. `conv:<projectId>` or `conv:`).
  async drainPrefix(prefix: string): Promise<void> {
    const matches = (key: string) =>
      key === prefix || key.startsWith(prefix + '/') || (prefix.endsWith(':') && key.startsWith(prefix));
    for (;;) {
      const matching = [...this.queues.entries()].filter(([key]) => matches(key)).map(([, task]) => task);
      if (!matching.length) return;
      await Promise.allSettled(matching);
    }
  }

  async drainAll(): Promise<void> {
    while (this.queues.size) {
      await Promise.allSettled([...this.queues.values()]);
    }
  }
}
