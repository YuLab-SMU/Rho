import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BrowserClient,
  BrowserProcessEntry,
  BrowserProcessHealth,
  BrowserProcessReport,
} from '../src/browser.js';
import { Icon } from './icons.js';
import './processes.css';

function formatUptime(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ${min % 60}m`;
  const days = Math.floor(hr / 24);
  return `${days}d ${hr % 24}h`;
}

function shortPath(full: string | undefined): string {
  if (!full) return '';
  return full.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

function roleLabel(entry: BrowserProcessEntry): string {
  if (entry.role === 'rho-service') return 'Rho service';
  if (entry.role === 'kernel-supervisor') {
    return entry.language === 'r' ? 'R kernel' : entry.language === 'python' ? 'Python kernel' : 'Notebook kernel';
  }
  if (entry.role === 'kernel-runner') {
    return entry.language === 'r' ? 'Orphan R runner' : entry.language === 'python' ? 'Orphan Python runner' : 'Orphan kernel runner';
  }
  return 'Core host';
}

function healthLabel(health: BrowserProcessHealth): string {
  if (health === 'healthy') return 'Healthy';
  if (health === 'stale-build') return 'Older build';
  if (health === 'detached') return 'Detached';
  return 'Orphaned';
}

export function ProcessesPage({
  client,
  back,
  onReport,
}: {
  client: BrowserClient;
  back?: { label: string; run: () => void };
  onReport?: (report: BrowserProcessReport) => void;
}) {
  const [report, setReport] = useState<BrowserProcessReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'ok' | 'info' | 'error'; title: string; detail?: string } | null>(null);
  const [confirmStop, setConfirmStop] = useState<BrowserProcessEntry | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const restartDialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const onReportRef = useRef(onReport);
  onReportRef.current = onReport;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const next = await client.processes();
      if (!mounted.current) return;
      setReport(next);
      onReportRef.current?.(next);
    } catch (error) {
      if (!mounted.current) return;
      const message = error instanceof Error ? error.message : 'Could not inspect local Rho processes.';
      setStatus({ kind: 'error', title: 'Could not read processes', detail: message });
    } finally {
      if (mounted.current && !quiet) setLoading(false);
    }
  }, [client]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const dialog = confirmDialog.current;
    if (!dialog) return;
    if (confirmStop && !dialog.open) dialog.showModal();
    else if (!confirmStop && dialog.open) dialog.close();
  }, [confirmStop]);

  useEffect(() => {
    const dialog = restartDialog.current;
    if (!dialog) return;
    if (confirmRestart && !dialog.open) dialog.showModal();
    else if (!confirmRestart && dialog.open) dialog.close();
  }, [confirmRestart]);

  async function stopEntry(entry: BrowserProcessEntry) {
    setConfirmStop(null);
    setBusyKey(`pid:${entry.pid}`);
    setStatus(null);
    try {
      const res = await client.pruneProcesses({ apply: true, pid: entry.pid });
      if (!mounted.current) return;
      setReport(res.report);
      onReport?.(res.report);
      const act = res.applied[0];
      if (res.stopped || act?.result === 'stopped') {
        setStatus({
          kind: 'ok',
          title: `Stopped ${roleLabel(entry)} (PID ${entry.pid})`,
          detail: act?.method ? `Stopped cleanly via ${act.method} and removed stale lease/socket files.` : undefined,
        });
      } else {
        setStatus({
          kind: 'error',
          title: `Could not stop PID ${entry.pid}`,
          detail: act?.detail ?? 'The process did not exit.',
        });
      }
    } catch (error) {
      if (!mounted.current) return;
      setStatus({ kind: 'error', title: `Could not stop PID ${entry.pid}`, detail: error instanceof Error ? error.message : String(error) });
    } finally {
      if (mounted.current) setBusyKey(null);
    }
  }

  async function pruneAllOrphans() {
    setBusyKey('prune-all');
    setStatus(null);
    try {
      const res = await client.pruneProcesses({ apply: true });
      if (!mounted.current) return;
      setReport(res.report);
      onReport?.(res.report);
      const done = res.applied.filter(a => a.result === 'stopped' || a.result === 'removed').length;
      const failed = res.applied.filter(a => a.result === 'failed').length;
      setStatus({
        kind: failed ? 'error' : 'ok',
        title: done ? `Cleaned up ${done} item${done === 1 ? '' : 's'}` : 'Nothing needed cleanup',
        detail: failed ? `${failed} item(s) could not be removed.` : 'Active services and normal detached sessions were left untouched.',
      });
    } catch (error) {
      if (!mounted.current) return;
      setStatus({ kind: 'error', title: 'Cleanup failed', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      if (mounted.current) setBusyKey(null);
    }
  }

  async function restartThisService(ifStale: boolean) {
    setConfirmRestart(false);
    setBusyKey('restart');
    setStatus({
      kind: 'info',
      title: 'Restarting Rho service…',
      detail: 'Active supervised R/Python sessions stay alive. Waiting for the new process to answer on this address.',
    });
    try {
      const reply = await client.restartService({ ifStale });
      if (!mounted.current) return;
      if (!reply.restarting) {
        setStatus({
          kind: 'ok',
          title: 'Already running the current build',
          detail: reply.buildId ? `Build ${reply.buildId} (PID ${reply.previousPid}).` : undefined,
        });
        await refresh(true);
        return;
      }
      // Poll until the restarted service comes back with a new PID.
      const prevPid = reply.previousPid;
      const until = Date.now() + 30_000;
      let reloaded: BrowserProcessReport | null = null;
      while (mounted.current && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 600));
        try {
          const next = await client.processes();
          if (next.currentPid !== prevPid) {
            reloaded = next;
            break;
          }
        } catch {
          // Expected briefly while the old process shuts down and the new one binds the port.
        }
      }
      if (!mounted.current) return;
      if (reloaded) {
        setReport(reloaded);
        onReport?.(reloaded);
        const currentSvc = reloaded.processes.find(p => p.pid === reloaded.currentPid);
        setStatus({
          kind: 'ok',
          title: `Reloaded Rho (PID ${reloaded.currentPid})`,
          detail: currentSvc?.currentBuildId ? `Now serving build ${currentSvc.currentBuildId}.` : 'Connected to the restarted service.',
        });
      } else {
        setStatus({
          kind: 'error',
          title: 'Service restart is still in progress',
          detail: 'Refresh in a moment or check `rho ps` in your terminal.',
        });
      }
    } catch (error) {
      if (!mounted.current) return;
      setStatus({ kind: 'error', title: 'Could not restart Rho', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      if (mounted.current) setBusyKey(null);
    }
  }

  const currentService = report?.processes.find(p => p.pid === report.currentPid);
  const currentIsStale = Boolean(currentService?.staleBuild);
  const cleanableCount = (report?.summary.orphaned ?? 0) + (report?.summary.staleRecords ?? 0) + (report?.summary.orphanSockets ?? 0);

  return <section className="project-page processes-page" aria-labelledby="processes-title">
    <header className="page-heading">
      <div>
        {back && <button className="text-button" onClick={back.run} style={{ marginBottom: 8 }}><Icon name="back" size={14} />{back.label}</button>}
        <h1 id="processes-title">Processes</h1>
        <p>Local Rho services, supervised R/Python kernels, and Core hosts on this machine. Reading here never starts a session or Host.</p>
      </div>
      <div className="processes-header-actions">
        <button disabled={loading || !!busyKey} onClick={() => void refresh()}>
          <Icon name="refresh" size={14} />
          <span>{loading ? 'Reading…' : 'Refresh'}</span>
        </button>
        {cleanableCount > 0 && <button className="danger" disabled={!!busyKey} onClick={() => void pruneAllOrphans()}>
          <Icon name="trash" size={14} />
          <span>{busyKey === 'prune-all' ? 'Cleaning…' : `Clean up orphaned (${cleanableCount})`}</span>
        </button>}
        {currentIsStale && <button className="primary" disabled={!!busyKey} onClick={() => setConfirmRestart(true)}>
          <Icon name="refresh" size={14} />
          <span>{busyKey === 'restart' ? 'Restarting…' : 'Restart to update'}</span>
        </button>}
      </div>
    </header>

    {status && <div className={'process-banner ' + status.kind} role={status.kind === 'error' ? 'alert' : 'status'}>
      <Icon name={status.kind === 'error' ? 'offline' : status.kind === 'ok' ? 'check' : 'refresh'} size={17} />
      <div className="process-banner-body">
        <strong>{status.title}</strong>
        {status.detail && <p>{status.detail}</p>}
      </div>
      <button className="small-button" onClick={() => setStatus(null)}>Dismiss</button>
    </div>}

    {currentIsStale && !status && <div className="process-banner" role="status">
      <Icon name="info" size={17} />
      <div className="process-banner-body">
        <strong>This Rho service is serving an older build</strong>
        <p>Running PID {currentService?.pid} ({currentService?.buildId ?? 'pre-stamp'}) while disk holds {currentService?.currentBuildId}. Restarting keeps supervised R/Python sessions alive and reconnects on the same port.</p>
      </div>
      <button className="primary small-button" disabled={!!busyKey} onClick={() => setConfirmRestart(true)}>Restart Rho</button>
    </div>}

    {report && <>
      <div className="processes-summary" role="region" aria-label="Process summary">
        <div className="process-stat">
          <span className="process-stat-label">Live processes</span>
          <span className="process-stat-value">{report.summary.total}</span>
        </div>
        <div className={'process-stat' + (report.summary.staleBuild ? ' warn' : '')}>
          <span className="process-stat-label">Older build</span>
          <span className="process-stat-value">{report.summary.staleBuild}</span>
        </div>
        <div className="process-stat">
          <span className="process-stat-label">Detached kernels</span>
          <span className="process-stat-value">{report.summary.detached}</span>
        </div>
        <div className={'process-stat' + (cleanableCount ? ' alert' : '')}>
          <span className="process-stat-label">Orphaned / stale</span>
          <span className="process-stat-value">{cleanableCount}</span>
        </div>
      </div>

      <section className="process-section" aria-labelledby="live-processes-heading">
        <div className="process-section-head">
          <h2 id="live-processes-heading">Running processes</h2>
          <span className="process-section-meta">
            {report.osScanAvailable ? 'Verified against OS process table' : 'Registry & lease view'}
          </span>
        </div>
        <div className="process-list">
          {!report.processes.length ? <div className="process-empty">No live Rho processes found.</div>
            : report.processes.map(entry => {
              const isCurrent = entry.pid === report.currentPid;
              const target = entry.role === 'rho-service' ? (entry.stateDir ?? entry.url) : (entry.projectRoot ?? entry.stateDir);
              const canStop = !isCurrent && (entry.health === 'orphaned' || (entry.health === 'detached' && entry.role === 'kernel-supervisor'));
              return <div
                key={`${entry.role}-${entry.pid}`}
                className={'process-row' + (entry.health === 'stale-build' ? ' is-stale' : entry.health === 'orphaned' ? ' is-orphaned' : '')}
              >
                <div className="process-row-main">
                  <div className="process-row-title">
                    <strong>{roleLabel(entry)}</strong>
                    <span className={'process-badge ' + entry.health}>{healthLabel(entry.health)}</span>
                    {isCurrent && <span className="process-badge current">This service</span>}
                    {entry.ephemeral && <span className="process-badge current">Temporary</span>}
                  </div>
                  <div className="process-meta-line">
                    <span className="process-mono">PID {entry.pid}{entry.childPid ? ` → child ${entry.childPid}` : ''}</span>
                    <span>Up {formatUptime(entry.uptimeMs)}</span>
                    {entry.url && <span className="process-mono">{entry.url}</span>}
                    {entry.buildId && <span className="process-mono">build {entry.buildId}</span>}
                  </div>
                  {target && <div className="process-path" title={target}>{shortPath(target)}</div>}
                  {entry.health !== 'healthy' && <p className="process-reason">{entry.reason}</p>}
                </div>
                <div className="process-row-actions">
                  {isCurrent && entry.staleBuild && <button className="small-button primary" disabled={!!busyKey} onClick={() => setConfirmRestart(true)}>Restart</button>}
                  {canStop && <button
                    className={'small-button' + (entry.health === 'orphaned' ? ' danger' : '')}
                    disabled={!!busyKey}
                    onClick={() => entry.health === 'orphaned' ? void stopEntry(entry) : setConfirmStop(entry)}
                  >
                    {busyKey === `pid:${entry.pid}` ? 'Stopping…' : 'Stop'}
                  </button>}
                </div>
              </div>;
            })}
        </div>
      </section>

      {(report.staleRecords.length > 0 || report.orphanSockets.length > 0) && <section className="process-section" aria-labelledby="stale-artifacts-heading">
        <div className="process-section-head">
          <h2 id="stale-artifacts-heading">Stale records &amp; dead sockets</h2>
          <button className="small-button danger" disabled={!!busyKey} onClick={() => void pruneAllOrphans()}>Remove all</button>
        </div>
        <div className="process-residual-list">
          {report.staleRecords.map(rec => <div key={rec.path} className="process-residual-row">
            <span className="process-path" title={rec.path}>{shortPath(rec.path)}</span>
            <span className="process-badge orphaned">{rec.kind} · {rec.reason}{rec.pid ? ` (PID ${rec.pid})` : ''}</span>
          </div>)}
          {report.orphanSockets.map(sock => <div key={sock} className="process-residual-row">
            <span className="process-path" title={sock}>{sock}</span>
            <span className="process-badge orphaned">dead socket</span>
          </div>)}
        </div>
      </section>}

      <p className="process-foot-note">
        Equivalent CLI commands: <code>rho ps</code>, <code>rho ps --prune --apply</code>, and <code>rho restart --if-stale</code>. Detached kernels time out automatically after 24 hours without an attached service.
      </p>
    </>}

    <dialog ref={confirmDialog} className="confirm" aria-labelledby="stop-proc-title" aria-describedby="stop-proc-body" onClose={() => setConfirmStop(null)}>
      {confirmStop && <>
        <h2 id="stop-proc-title">Stop detached {roleLabel(confirmStop)}?</h2>
        <p id="stop-proc-body">
          PID {confirmStop.pid}{confirmStop.childPid ? ` (child ${confirmStop.childPid})` : ''} for <strong>{shortPath(confirmStop.projectRoot)}</strong> is currently detached. Stopping it ends that live session; unsaved in-memory variables will be lost.
        </p>
        <div className="dialog-actions">
          <button onClick={() => setConfirmStop(null)}>Cancel</button>
          <button className="danger" onClick={() => void stopEntry(confirmStop)}>Stop session</button>
        </div>
      </>}
    </dialog>

    <dialog ref={restartDialog} className="confirm" aria-labelledby="restart-svc-title" aria-describedby="restart-svc-body" onClose={() => setConfirmRestart(false)}>
      <h2 id="restart-svc-title">Restart this Rho service?</h2>
      <p id="restart-svc-body">
        Rho will stop PID {report?.currentPid} and start the current disk build on the same port. Active supervised R/Python sessions stay alive across the restart.
      </p>
      <div className="dialog-actions">
        <button onClick={() => setConfirmRestart(false)}>Cancel</button>
        <button className="primary" onClick={() => void restartThisService(false)}>Restart Rho</button>
      </div>
    </dialog>
  </section>;
}
