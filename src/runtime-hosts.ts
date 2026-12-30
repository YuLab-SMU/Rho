import { metadata } from './storage/metadata.js';
import path from 'node:path';
import { Shutdown } from './shutdown.js';
import type { ConsoleRunner, TerminalHost } from '@rho-workspace/plugin-console';
import type { Figures } from '@rho-workspace/plugin-figures';
import type { KernelHost } from '@rho-workspace/plugin-kernel';
import type { SkillsHost } from '@rho-workspace/plugin-skills';
import { localBrowserId } from './browser-access.js';
import type { CoreBridge } from './bridge.js';
import type { Plugins } from './plugins.js';
import { isEphemeralStatePath } from './processes.js';
import type { Project } from './state.js';
import type { ServiceConfig } from './server.js';

export interface RuntimeHostsCallbacks {
  emit: (project: Project, type: string, subject: string, principalId?: string) => Promise<void>;
  serial: <T>(key: string, execute: () => Promise<T>) => Promise<T>;
  isClosing: () => boolean;
}

// Per-project runtime host coordinator extracted from RhoService:
// owns KernelHost, ConsoleRunner, TerminalHost, Figures and SkillsHost lifecycles,
// service-owned reattachment of surviving supervised kernel leases, cold read-only
// kernel inspection and orderly shutdown without changing single-process ownership.
export class RuntimeHosts {
  private consoles = new Map<string, ConsoleRunner>();
  private terminals = new Map<string, TerminalHost>();
  private kernels = new Map<string, KernelHost>();
  private figures = new Map<string, Figures>();
  private skillHosts = new Map<string, SkillsHost>();

  constructor(
    private config: ServiceConfig,
    private plugins: Plugins,
    private bridge: CoreBridge,
    private callbacks: RuntimeHostsCallbacks,
  ) {}

  existingKernel(projectId: string): KernelHost | undefined { return this.kernels.get(projectId); }
  existingTerminal(projectId: string): TerminalHost | undefined { return this.terminals.get(projectId); }
  existingConsole(projectId: string): ConsoleRunner | undefined { return this.consoles.get(projectId); }

  readPlaces(p: Project) {
    return this.kernels.get(p.id)?.places() ?? this.plugins.need('kernel').readKernelPlacesCold(p.root, metadata(p, 'kernel'));
  }

  async hasLiveKernelLease(p: Project): Promise<boolean> {
    const kernel = this.plugins.optional('kernel');
    if (!kernel) return false;
    const leases = await kernel.inspectKernelLeases(p.root).catch(() => []);
    return leases.some(l => l.supervisorAlive || l.runnerAlive);
  }

  async unverifiedRemoteSessions(p: Project) {
    const kernel = this.plugins.optional('kernel');
    if (!kernel) return [];
    const attached = this.kernels.get(p.id)?.connectedRemoteSessionIds();
    return (await kernel.remoteKernelLeaseIds(p.root)).filter(id => !attached?.has(id));
  }

  // Service-lifecycle reattachment: on startup with keepSessions enabled, proactively reattach
  // surviving local and remote sessions so running-cell reconciliation and processRegistry state
  // belong to the service lifecycle rather than waiting on a browser/API kernel.read call.
  async reattachSupervisedProjects(projects: readonly Project[]): Promise<void> {
    if (!this.config.keepSessions || !this.plugins.optional('kernel')) return;
    for (const p of projects) {
      try {
        if (await this.hasLiveKernelLease(p) || (await this.unverifiedRemoteSessions(p)).length) {
          await this.kernelFor(p).reattach();
        }
      } catch {
        // Missing folders or unreadable leases never block service startup.
      }
    }
  }

  // Reads can use an existing host. A lease on disk alone never triggers reattachment.
  async readKernel(p: Project, limit?: number, cellId?: string) {
    const existing = this.kernels.get(p.id);
    if (existing) return existing.read(limit, cellId);
    return this.plugins.need('kernel').readKernelSnapshotCold(p.root, limit, cellId, this.plugins.recordsFor(p.id, 2).notebookRecords);
  }

  async readKernelEvents(p: Project, limit?: number) {
    return this.plugins.need('kernel').kernelEvents(await this.readKernel(p, limit));
  }

  consoleFor(p: Project): ConsoleRunner {
    let runner = this.consoles.get(p.id);
    if (!runner) {
      const { ConsoleRunner } = this.plugins.need('console');
      let pending: NodeJS.Timeout | undefined;
      const changed = () => {
        if (pending || this.callbacks.isClosing()) return;
        pending = setTimeout(() => {
          pending = undefined;
          void this.callbacks.serial(p.id, () => this.callbacks.emit(p, 'console.changed', p.id, localBrowserId)).catch(() => {});
        }, 250);
      };
      runner = new ConsoleRunner(p.root, { metadata: metadata(p, 'console'), limits: this.config.console, onChange: changed });
      this.consoles.set(p.id, runner);
    }
    return runner;
  }

  terminalsFor(p: Project): TerminalHost {
    let host = this.terminals.get(p.id);
    if (!host) {
      const { TerminalHost } = this.plugins.need('console');
      let pending: NodeJS.Timeout | undefined;
      const changed = () => {
        if (pending || this.callbacks.isClosing()) return;
        pending = setTimeout(() => {
          pending = undefined;
          void this.callbacks.serial(p.id, () => this.callbacks.emit(p, 'console.changed', p.id, localBrowserId)).catch(() => {});
        }, 250);
      };
      host = new TerminalHost(p.root, { metadata: metadata(p, 'console'), limits: this.config.terminal, python: this.config.python, shell: this.config.terminalShell, onChange: changed });
      this.terminals.set(p.id, host);
    }
    return host;
  }

  kernelFor(p: Project): KernelHost {
    let host = this.kernels.get(p.id);
    if (!host) {
      const { KernelHost } = this.plugins.need('kernel');
      const layout = this.plugins.recordsFor(p.id, 2);
      let pending: NodeJS.Timeout | undefined;
      const changed = () => {
        if (pending || this.callbacks.isClosing()) return;
        // A completed index save already announced this burst. Send a
        // separate progress signal only if the output is still pending.
        const cursor = layout.lastNotebookEvent;
        pending = setTimeout(() => {
          pending = undefined;
          void this.callbacks.serial(p.id, async () => {
            if (layout.lastNotebookEvent === cursor) await this.callbacks.emit(p, 'kernel.changed', p.id, localBrowserId);
          }).catch(() => {});
        }, 250);
      };
      const figures = this.plugins.optional('figures');
      const ephemeral = this.config.ephemeralState ?? isEphemeralStatePath(this.config.stateDir);
      const records = layout.notebookRecords;
      host = new KernelHost(p.root, { metadata: metadata(p, 'kernel'),
        records,
        limits: this.config.kernel,
        rscript: this.bridge.rscript,
        python: this.config.python,
        ssh: this.config.ssh,
        hoploom: this.config.hoploom ?? this.config.serverctl,
        keepSessions: this.config.keepSessions,
        ownerStateDir: path.resolve(this.config.stateDir),
        ephemeralOwnerState: ephemeral,
        onProcessChange: event => {
          if (!this.config.processRegistry || !event.supervisorPid) return;
          if (event.action === 'unregister') return void this.config.processRegistry.unregister(event.supervisorPid).catch(() => {});
          return void this.config.processRegistry.register({
            pid: event.supervisorPid,
            childPid: event.pid,
            kind: 'worker',
            role: 'kernel-supervisor',
            state: path.resolve(this.config.stateDir),
            projectRoot: path.resolve(event.root),
            sessionId: event.sessionId,
            language: event.language,
            leaseFile: event.leaseFile,
            socketPath: event.socketPath,
            detached: Boolean(event.detached),
            ephemeral,
            command: process.execPath,
            parentPid: process.pid,
            startedAt: event.startedAt,
          }).catch(() => {});
        },
        onChange: changed,
        ...(figures ? {
          onFigureOutput: offer => this.figuresFor(p).capture(offer),
          extensions: { r: [figures.rExtension], python: [figures.pythonExtension] },
          remoteExtensions: { r: [figures.rExtension], python: [figures.pythonExtension] },
        } : {}),
      });
      this.kernels.set(p.id, host);
    }
    return host;
  }

  figuresFor(p: Project): Figures {
    let host = this.figures.get(p.id);
    if (!host) {
      const { Figures } = this.plugins.need('figures');
      const hasKernel = Boolean(this.plugins.optional('kernel'));
      const legacyKernel = () => hasKernel ? this.kernelFor(p) : null;
      host = new Figures(
        p.root,
        hasKernel ? {
          record: (cellId, plot) => legacyKernel()!.figureRecord(cellId, plot),
          saved: (sha256, page) => legacyKernel()!.savedFigure(sha256, page),
          savedMatches: filter => legacyKernel()!.savedFigureMatches(filter),
          listPlotCandidates: () => legacyKernel()!.listPlotCandidates(),
        } : {},
        this.config.figures ?? {},
        metadata(p, 'figures'),
        {
          protectedRevisions: async () => {
            const cited = new Set<string>();
            const ann = this.plugins.project(p.root, p.id).annotations;
            if (ann) {
              const all = await ann.state().catch(() => []);
              for (const t of all as any[]) {
                const rev = t?.anchor?.kind === 'figure' ? t?.anchor?.figure?.revision : undefined;
                if (typeof rev === 'string' && /^fr-[a-f0-9]{32}$/.test(rev)) cited.add(rev);
              }
            }
            return cited;
          },
        },
      );
      this.figures.set(p.id, host);
    }
    return host;
  }

  skillsFor(p: Project): SkillsHost {
    let host = this.skillHosts.get(p.id);
    if (!host) {
      const { SkillsHost } = this.plugins.need('skills');
      const changed = () => {
        if (!this.callbacks.isClosing()) {
          setTimeout(() => {
            void this.callbacks.serial(p.id, () => this.callbacks.emit(p, 'skills.changed', p.id, localBrowserId)).catch(() => {});
          }, 0);
        }
      };
      host = new SkillsHost(p.root, { metadata: metadata(p, 'skills'), limits: this.config.skills, onChange: changed });
      this.skillHosts.set(p.id, host);
    }
    return host;
  }

  async runningIn<T>(p: Project, answeringConversations: T[], commandsRead: number) {
    if (!this.kernels.has(p.id) && await this.hasLiveKernelLease(p)) {
      this.kernelFor(p);
    }
    return {
      conversations: answeringConversations,
      sessions: (await this.kernels.get(p.id)?.read(1))?.sessions.filter(s => s.state !== 'ended') ?? [],
      terminals: this.terminals.get(p.id)?.list().terminals.filter(t => !t.endedAt) ?? [],
      commands: (await this.consoles.get(p.id)?.list(commandsRead))?.commands.filter(c => c.state === 'running') ?? [],
    };
  }

  async closeAll(projects: readonly Project[], stopSessions: boolean): Promise<void> {
    const cleanup = new Shutdown();
    for (const runner of this.consoles.values()) await cleanup.attempt(() => runner.close());
    for (const host of this.terminals.values()) await cleanup.attempt(() => host.shutdown());
    if (stopSessions && this.config.keepSessions && this.plugins.optional('kernel')) {
      for (const p of projects) {
        await cleanup.attempt(async () => {
          if (!this.kernels.has(p.id) && await this.hasLiveKernelLease(p)) await this.kernelFor(p).reattach();
        });
      }
    }
    for (const host of this.kernels.values()) {
      await cleanup.attempt(() => host.close({ detach: !stopSessions && !!this.config.keepSessions, save: stopSessions && !!this.config.keepSessions }));
    }
    for (const host of this.skillHosts.values()) await cleanup.attempt(() => host.close());
    cleanup.check();
  }
}
