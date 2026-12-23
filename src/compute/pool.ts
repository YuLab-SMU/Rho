import { Worker } from 'node:worker_threads';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';

export const computeLimits = { maxComputeWorkers: 2, maxComputeQueue: 32 };
type Publish = (expected: number | null, body: unknown) => Promise<boolean>;
type Job = { publish?: Publish; key: string; message: unknown; resolve: (value: any) => void; reject: (error: Error) => void };
type Slot = { worker?: Worker; active?: Job };

// Keep a project's derived state in one worker. Different projects can run
// concurrently. A failed read is reported to the caller and never replayed.
export class ComputePool {
  private slots: Slot[] = [];
  private assigned = new Map<string, Slot>();
  private queue: Job[] = [];
  private closed = false;
  readonly limits;
  constructor(limits: Partial<typeof computeLimits>, private changed: (projectId: string) => void,
    private script = new URL('./worker.js', import.meta.url)) {
    const { maxComputeWorkers = 2, maxComputeQueue = 32 } = limits;
    requireThat(Number.isSafeInteger(maxComputeWorkers) && maxComputeWorkers > 0 &&
      Number.isSafeInteger(maxComputeQueue) && maxComputeQueue >= 0, 'invalid', 'Choose positive compute capacity and a non-negative queue size.');
    this.limits = { maxComputeWorkers, maxComputeQueue };
  }
  private choose(key: string) {
    const known = this.assigned.get(key);
    if (known) return known;
    if (this.slots.length < this.limits.maxComputeWorkers) this.slots.push({});
    const load = new Map(this.slots.map(slot => [slot, Number(!!slot.active) * (this.assigned.size + 1)]));
    for (const slot of this.assigned.values()) load.set(slot, load.get(slot)! + 1);
    return this.slots.reduce((a,b) => load.get(a)! <= load.get(b)! ? a : b);
  }
  async run<T>(key: string, message: unknown, publish?: Publish): Promise<T> {
    requireThat(!this.closed, 'unavailable', 'Compute workers are closing.');
    const slot = this.choose(key);
    requireThat(!slot.active || this.queue.length < this.limits.maxComputeQueue, 'limit',
      'The compute queue is full. Retry the read later.', { limit: 'maxComputeQueue', ...this.limits });
    this.assigned.set(key, slot);
    return new Promise<T>((resolve, reject) => {
      const job = { key, message, resolve, reject, publish };
      if (slot.active) this.queue.push(job);
      else this.start(slot, job);
    });
  }
  private start(slot: Slot, job: Job) {
    slot.active = job;
    try {
      if (!slot.worker) {
        const worker = slot.worker = new Worker(this.script, { execArgv: [] });
        const failed = () => {
          if (slot.worker !== worker) return;
          slot.worker = undefined;
          slot.active?.reject(new Fault('unavailable', 'The compute worker stopped before the read finished.'));
          this.next(slot);
        };
        worker.once('error', failed);
        worker.once('exit', failed);
        worker.on('message', msg => {
          if (slot.worker !== worker) return;
          if (msg.changed) { this.changed(msg.changed); return; }
          const task = slot.active;
          if (!task) return;
          if (msg.claims) {
            const { id, expected, body } = msg.claims;
            const reply = (written: boolean) => {
              if (slot.active === task) worker.postMessage({ published: id, written });
            };
            if (!task.publish) reply(false);
            else void task.publish(expected, body).then(reply, () => reply(false));
            return;
          }
          if (msg.error) task.reject(new Fault(msg.error.kind, msg.error.message, msg.error.details));
          else task.resolve(msg.value);
          this.next(slot);
        });
      }
      slot.worker.ref();
      slot.worker.postMessage(job.message);
    } catch (error) { job.reject(error as Error); this.next(slot); }
  }
  private next(slot: Slot) {
    slot.active = undefined;
    slot.worker?.unref();
    const index = this.queue.findIndex(job => this.assigned.get(job.key) === slot);
    if (index >= 0 && !this.closed) this.start(slot, this.queue.splice(index, 1)[0]);
  }
  invalidate(key: string, remove = false) {
    const slot = this.assigned.get(key);
    if (!slot) return;
    slot.worker?.postMessage({ invalidate: key, remove });
    if (remove) {
      this.assigned.delete(key);
      this.queue = this.queue.filter(job => {
        if (job.key !== key) return true;
        job.reject(new Fault('unavailable', 'The project was closed during the read.'));
        return false;
      });
    }
  }
  async close() {
    this.closed = true;
    const stopped = new Fault('unavailable', 'The service closed during the read.');
    for (const job of this.queue.splice(0)) job.reject(stopped);
    await Promise.all(this.slots.map(slot => {
      slot.active?.reject(stopped);
      slot.active = undefined;
      const { worker } = slot;
      if (!worker) return;
      return new Promise<void>(resolve => {
        worker.ref();
        const timer = setTimeout(() => void worker.terminate(), 3000);
        worker.once('exit', () => { clearTimeout(timer); resolve(); });
        worker.postMessage({ close: true });
      });
    }));
    this.assigned.clear();
  }
}
