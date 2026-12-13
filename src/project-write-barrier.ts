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
  private inFlight = new Map<string, Set<Promise<unknown>>>();

  epoch(projectId: string): number {
    return this.workspaceEpochs.get(projectId) ?? 0;
  }

  isRestoring(projectId: string): boolean {
    return this.restoringProjects.has(projectId);
  }

  inFlightCount(projectId: string): number {
    return this.inFlight.get(projectId)?.size ?? 0;
  }

  // Tracks non-serialized mutating dispatches (e.g. `kernel.run`, `console.terminal.write`,
  // `extension.call`) that intentionally bypass `serial(projectId)` to avoid deadlocks so
  // `workspace.restore` can fence new entries and mechanically drain or refuse active writers.
  trackInFlight<T>(projectId: string, execute: () => Promise<T>): Promise<T> {
    let bucket = this.inFlight.get(projectId);
    if (!bucket) {
      bucket = new Set();
      this.inFlight.set(projectId, bucket);
    }
    const task = execute();
    bucket.add(task);
    void task.finally(() => {
      const current = this.inFlight.get(projectId);
      if (!current) return;
      current.delete(task);
      if (current.size === 0) this.inFlight.delete(projectId);
    }).catch(() => {});
    return task;
  }

  // Waits up to `timeoutMs` for all tracked in-flight bypass writers on `projectId` to settle.
  // Returns `true` when drained to 0, or `false` if active writers remain after the timeout.
  async drainInFlight(projectId: string, timeoutMs = 2000): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      const bucket = this.inFlight.get(projectId);
      if (!bucket || bucket.size === 0) return true;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const snapshot = [...bucket];
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(snapshot),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, remaining);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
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
