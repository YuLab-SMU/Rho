import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import type { GraphProjectRef, LiveProjectPorts, WorkLayersService } from '../graph/service.js';
import type { GraphReadInput } from '../graph/hot-graph.js';
import type { PerspectiveSummary } from '../perspective.js';
import type { PluginConfig } from '../plugins.js';
import type { Project } from '../state.js';
import type { Tables, lexicalCsvDeclaration } from '@rho-workspace/plugin-tables';
import type { Charts } from '@rho-workspace/plugin-charts';
import { ComputePool, type computeLimits } from './pool.js';

type Options = PluginConfig & Partial<typeof computeLimits>;
type Result<F extends (...args: any[]) => unknown> = Awaited<ReturnType<F>>;

export class ComputeService {
  readonly pool;
  private epochs = new Map<string, Int32Array>();
  constructor(private config: Options, changed: (id: string) => void,
    private records?: (projectId: string) => import('../storage/layout.js').RecordLayout | undefined) {
    this.pool = new ComputePool(config, changed);
  }
  private epoch(id: string) {
    let epoch = this.epochs.get(id);
    if (!epoch) this.epochs.set(id, epoch = new Int32Array(new SharedArrayBuffer(4)));
    return epoch;
  }
  invalidate(id: string) {
    Atomics.add(this.epoch(id), 0, 1);
    this.pool.invalidate(id);
  }
  closeProject(id: string) {
    this.invalidate(id);
    this.pool.invalidate(id, true);
    this.epochs.delete(id);
  }
  async close() {
    for (const id of this.epochs.keys()) this.invalidate(id);
    await this.pool.close();
    this.epochs.clear();
  }

  private async graph<T>(op: string, project: GraphProjectRef, ports: LiveProjectPorts, input?: unknown): Promise<T> {
    const epoch = this.epoch(project.id), start = Atomics.load(epoch, 0);
    const current = () => start === Atomics.load(epoch, 0) && (ports.currentEpoch?.() ?? true);
    const [terminal, consoleCommands, labels, principals, kernel] = await Promise.all([
      ports.readTerminalCommands?.(), ports.readConsoleCommands?.(), ports.readAgentLabels?.(), ports.readProjectPrincipals?.(), ports.liveCells?.(),
    ]);
    requireThat(current(), 'conflict', 'Project changed before the graph read. Read again.');
    const layout = this.records?.(project.id);
    const value = await this.pool.run<T>(project.id, {
      op, project, epoch, start, input, format: layout?.store.format,
      live: {
        terminal, consoleCommands, labels, principals, kernel, turns: ports.liveTurns?.(),
        commandLimits: ports.commandLimits, execution: ports.execution,
        canReadFigures: ports.canReadFigures,
        person: ports.readPersonPerspective?.(), agentEnabled: ports.agentEnabled,
        lease: ports.ownsProject?.() ? ports.lease : undefined,
        observeOnly: ports.observeOnly || !ports.ownsProject?.(),
      },
    }, async (expected, body) => {
      if (layout?.store.format !== 4 || !current() || !ports.ownsProject?.() || ports.observeOnly) return false;
      const result = await layout.store.owner('rho').commit({ changes: [
        { kind: 'metadata', id: 'rho/claims-ledger.json', expected, body },
      ] });
      return result.state === 'committed';
    });
    if (!current()) throw new Fault('conflict', 'Project changed during the graph read. Read again.');
    return value;
  }

  read(project: GraphProjectRef, input: GraphReadInput = {}, ports: LiveProjectPorts = {}) {
    return this.graph<Result<WorkLayersService['read']>>('read', project, ports, input);
  }
  digest(project: GraphProjectRef, maxTokens?: number, ports: LiveProjectPorts = {}, refs?: Readonly<Record<string, string>>, options?: { includeToolHints?: boolean }) {
    return this.graph<Result<WorkLayersService['digest']>>('digest', project, ports, { maxTokens, refs, options });
  }
  projection(project: GraphProjectRef, ports: LiveProjectPorts = {}, input?: unknown) {
    return this.graph<unknown>('projection', project, ports, input);
  }
  syncProject(project: GraphProjectRef, ports: LiveProjectPorts = {}) {
    return this.graph<{ hot: { perspective: PerspectiveSummary } }>('sync', project, ports);
  }

  table(project: Project, op: 'page', input: unknown): Promise<Result<Tables['page']>>;
  table(project: Project, op: 'plot', input: unknown): Promise<Result<Charts['plot']>>;
  table(project: Project, op: 'declaration', input: unknown): Promise<Result<typeof lexicalCsvDeclaration>>;
  table(project: Project, op: 'selection', input: unknown): Promise<{ namespace?: string }>;
  async table(project: Project, task: string, input: unknown) {
    const epoch = this.epoch(project.id), start = Atomics.load(epoch, 0);
    const value = await this.pool.run<any>(project.id, { op: 'table', task, project, input, format: this.records?.(project.id)?.store.format, resources: this.config.resources });
    requireThat(start === Atomics.load(epoch, 0), 'conflict', 'Project changed during the table read. Read again.');
    return value;
  }
}
