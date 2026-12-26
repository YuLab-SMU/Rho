import { pluralSuffix, uiText } from './i18n/messages.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type {
  BrowserClient,
  BrowserProcessEntry,
  BrowserProcessHealth,
  BrowserProcessReport,
} from '../src/browser.js';
import { Icon } from './icons.js';
import { ActionButton, easings, HoldButton, listRowVariants, RollingNumber, springs, staggerDelay } from './ui/index.js';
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
  if (entry.role === 'rho-service') return uiText("Rho service");
  if (entry.role === 'kernel-supervisor') {
    return entry.language === 'r' ? uiText("R kernel") : entry.language === 'python' ? uiText("Python kernel") : uiText("Notebook kernel");
  }
  if (entry.role === 'kernel-runner') {
    const orphan = entry.health === 'orphaned';
    if (entry.language === 'r') return orphan ? uiText("Orphan R runner") : uiText("R kernel");
    if (entry.language === 'python') return orphan ? uiText("Orphan Python runner") : uiText("Python kernel");
    return orphan ? uiText("Orphan kernel runner") : uiText("Kernel runner");
  }
  return uiText("Core host");
}

function healthLabel(health: BrowserProcessHealth): string {
  if (health === 'healthy') return uiText("Healthy");
  if (health === 'stale-build') return uiText("Older build");
  if (health === 'detached') return uiText("Detached");
  return uiText("Orphaned");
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
      const message = error instanceof Error ? error.message : uiText("Could not inspect local Rho processes.");
      setStatus({ kind: 'error', title: uiText("Could not read processes"), detail: message });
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
          title: uiText("Stopped {0} (PID {1})", roleLabel(entry), entry.pid),
          detail: act?.method ? uiText("Stopped cleanly via {0} and removed stale lease/socket files.", act.method) : undefined,
        });
      } else {
        setStatus({
          kind: 'error',
          title: uiText("Could not stop PID {0}", entry.pid),
          detail: act?.detail ?? uiText("The process did not exit."),
        });
      }
    } catch (error) {
      if (!mounted.current) return;
      setStatus({ kind: 'error', title: uiText("Could not stop PID {0}", entry.pid), detail: error instanceof Error ? error.message : String(error) });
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
        title: done ? uiText("Cleaned up {0} item{1}", done, pluralSuffix(done)) : uiText("Nothing needed cleanup"),
        detail: failed ? uiText("{0} item(s) could not be removed.", failed) : uiText("Active services and normal detached sessions were left untouched."),
      });
    } catch (error) {
      if (!mounted.current) return;
      setStatus({ kind: 'error', title: uiText("Cleanup failed"), detail: error instanceof Error ? error.message : String(error) });
    } finally {
      if (mounted.current) setBusyKey(null);
    }
  }

  async function restartThisService(ifStale: boolean) {
    setConfirmRestart(false);
    setBusyKey('restart');
    setStatus({
      kind: 'info',
      title: uiText("Restarting Rho service…"),
      detail: uiText("Active supervised R/Python sessions stay alive. Waiting for the new process to answer on this address."),
    });
    try {
      const reply = await client.restartService({ ifStale });
      if (!mounted.current) return;
      if (!reply.restarting) {
        setStatus({
          kind: 'ok',
          title: uiText("Already running the current build"),
          detail: reply.buildId ? uiText("Build {0} (PID {1}).", reply.buildId, reply.previousPid) : undefined,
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
          title: uiText("Reloaded Rho (PID {0})", reloaded.currentPid),
          detail: currentSvc?.currentBuildId ? uiText("Now serving build {0}.", currentSvc.currentBuildId) : uiText("Connected to the restarted service."),
        });
      } else {
        setStatus({
          kind: 'error',
          title: uiText("Service restart is still in progress"),
          detail: uiText("Refresh in a moment or check `rho ps` in your terminal."),
        });
      }
    } catch (error) {
      if (!mounted.current) return;
      setStatus({ kind: 'error', title: uiText("Could not restart Rho"), detail: error instanceof Error ? error.message : String(error) });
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
        <h1 id="processes-title">{uiText("Processes")}</h1>
        <p>{uiText("Local Rho services, supervised R/Python kernels, and Core hosts on this machine. Reading here never starts a session or Host.")}</p>
      </div>
      <div className="processes-header-actions">
        <ActionButton loading={loading} loadingLabel={uiText("Reading processes…")} disabled={!!busyKey} onClick={() => void refresh()}>
          <Icon name="refresh" size={14} />
          <span>{uiText("Refresh")}</span>
        </ActionButton>
        {cleanableCount > 0 && <HoldButton
          className="danger"
          durationMs={650}
          holdHint={uiText("Keep holding…")}
          loading={busyKey === 'prune-all'}
          loadingLabel={uiText("Cleaning orphaned items…")}
          disabled={!!busyKey}
          onConfirm={() => void pruneAllOrphans()}
        >
          <Icon name="trash" size={14} />
          <span>{uiText("Hold to clean up (")}<RollingNumber value={cleanableCount} />)</span>
        </HoldButton>}
        {currentIsStale && <ActionButton className="primary" loading={busyKey === 'restart'} loadingLabel={uiText("Restarting…")} disabled={!!busyKey} onClick={() => setConfirmRestart(true)}>
          <Icon name="refresh" size={14} />
          <span>{uiText("Restart to update")}</span>
        </ActionButton>}
      </div>
    </header>

    <AnimatePresence initial={false}>
      {status && <motion.div
        key={status.kind + status.title}
        initial={{ opacity: 0, y: -6, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.99 }}
        transition={{ duration: 0.18, ease: easings.outExpo }}
        className={'process-banner ' + status.kind}
        role={status.kind === 'error' ? 'alert' : 'status'}
      >
        <Icon name={status.kind === 'error' ? 'offline' : status.kind === 'ok' ? 'check' : 'refresh'} size={17} />
        <div className="process-banner-body">
          <strong>{status.title}</strong>
          {status.detail && <p>{status.detail}</p>}
        </div>
        <button className="small-button" onClick={() => setStatus(null)}>{uiText("Dismiss")}</button>
      </motion.div>}
    </AnimatePresence>

    {currentIsStale && !status && <div className="process-banner" role="status">
      <Icon name="info" size={17} />
      <div className="process-banner-body">
        <strong>{uiText("This Rho service is serving an older build")}</strong>
        <p>{uiText("Running PID")} {currentService?.pid} ({currentService?.buildId ?? 'pre-stamp'}{uiText(") while disk holds")} {currentService?.currentBuildId}{uiText(". Restarting keeps supervised R/Python sessions alive and reconnects on the same port.")}</p>
      </div>
      <ActionButton className="primary small-button" loading={busyKey === 'restart'} loadingLabel={uiText("Restarting…")} disabled={!!busyKey} onClick={() => setConfirmRestart(true)}>{uiText("Restart Rho")}</ActionButton>
    </div>}

    {report && <>
      <div className="processes-summary" role="region" aria-label={uiText("Process summary")}>
        {([
          { key: 'total', label: uiText("Live processes"), value: report.summary.total, tone: '' },
          { key: 'stale', label: uiText("Older build"), value: report.summary.staleBuild, tone: report.summary.staleBuild ? ' warn' : '' },
          { key: 'detached', label: uiText("Detached kernels"), value: report.summary.detached, tone: '' },
          { key: 'cleanable', label: uiText("Orphaned / stale"), value: cleanableCount, tone: cleanableCount ? ' alert' : '' },
        ] as const).map((stat, idx) => (
          <motion.div
            key={stat.key}
            className={'process-stat' + stat.tone}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: easings.outExpo, delay: staggerDelay(idx, 0.032) }}
          >
            <span className="process-stat-label">{stat.label}</span>
            <span className="process-stat-value"><RollingNumber value={stat.value} /></span>
          </motion.div>
        ))}
      </div>

      <section className="process-section" aria-labelledby="live-processes-heading">
        <div className="process-section-head">
          <h2 id="live-processes-heading">{uiText("Running processes")}</h2>
          <span className="process-section-meta">
            {report.osScanAvailable ? uiText("Verified against OS process table") : uiText("Registry & lease view")}
          </span>
        </div>
        <div className="process-list">
          {!report.processes.length ? <div className="process-empty">{uiText("No live Rho processes found.")}</div>
            : <AnimatePresence mode="popLayout" initial={false}>{report.processes.map((entry, idx) => {
              const isCurrent = entry.pid === report.currentPid;
              const target = entry.role === 'rho-service' ? (entry.stateDir ?? entry.url) : (entry.projectRoot ?? entry.stateDir);
              const canStop = !isCurrent && (entry.health === 'orphaned' || (entry.health === 'detached' && entry.role === 'kernel-supervisor'));
              return <motion.div
                layout="position"
                custom={idx}
                variants={listRowVariants}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={{ layout: springs.snappy }}
                key={`${entry.role}-${entry.pid}`}
                className={'process-row' + (entry.health === 'stale-build' ? ' is-stale' : entry.health === 'orphaned' ? ' is-orphaned' : '')}
              >
                <div className="process-row-main">
                  <div className="process-row-title">
                    <strong>{roleLabel(entry)}</strong>
                    <span className={'process-badge ' + entry.health}>{healthLabel(entry.health)}</span>
                    {isCurrent && <span className="process-badge current">{uiText("This service")}</span>}
                    {entry.ephemeral && <span className="process-badge current">{uiText("Temporary")}</span>}
                  </div>
                  <div className="process-meta-line">
                    <span className="process-mono">PID {entry.pid}{entry.childPid ? (" " + uiText("→ child {0}", entry.childPid)) : ''}</span>
                    <span>{uiText("Up")} {formatUptime(entry.uptimeMs)}</span>
                    {entry.url && <span className="process-mono">{entry.url}</span>}
                    {entry.buildId && <span className="process-mono">{uiText("build")} {entry.buildId}</span>}
                  </div>
                  {target && <div className="process-path" title={target}>{shortPath(target)}</div>}
                  {entry.health !== 'healthy' && <p className="process-reason">{entry.reason}</p>}
                </div>
                <div className="process-row-actions">
                  {isCurrent && entry.staleBuild && <ActionButton className="small-button primary" loading={busyKey === 'restart'} loadingLabel={uiText("Restarting…")} disabled={!!busyKey} onClick={() => setConfirmRestart(true)}>{uiText("Restart")}</ActionButton>}
                  {canStop && <ActionButton
                    className={'small-button' + (entry.health === 'orphaned' ? ' danger' : '')}
                    loading={busyKey === `pid:${entry.pid}`}
                    loadingLabel={uiText("Stopping…")}
                    disabled={!!busyKey}
                    onClick={() => entry.health === 'orphaned' ? void stopEntry(entry) : setConfirmStop(entry)}
                  >
                    {uiText("Stop")}
                  </ActionButton>}
                </div>
              </motion.div>;
            })}</AnimatePresence>}
        </div>
      </section>

      {(report.staleRecords.length > 0 || report.orphanSockets.length > 0) && <section className="process-section" aria-labelledby="stale-artifacts-heading">
        <div className="process-section-head">
          <h2 id="stale-artifacts-heading">{uiText("Stale records & dead sockets")}</h2>
          <HoldButton className="small-button danger" durationMs={600} holdHint={uiText("Hold to remove…")} loading={busyKey === 'prune-all'} loadingLabel={uiText("Removing…")} disabled={!!busyKey} onConfirm={() => void pruneAllOrphans()}>{uiText("Hold to remove all")}</HoldButton>
        </div>
        <div className="process-residual-list">
          {report.staleRecords.map(rec => <div key={rec.path} className="process-residual-row">
            <span className="process-path" title={rec.path}>{shortPath(rec.path)}</span>
            <span className="process-badge orphaned">{rec.kind} · {rec.reason}{rec.pid ? (" " + uiText("(PID {0})", rec.pid)) : ''}</span>
          </div>)}
          {report.orphanSockets.map(sock => <div key={sock} className="process-residual-row">
            <span className="process-path" title={sock}>{sock}</span>
            <span className="process-badge orphaned">{uiText("dead socket")}</span>
          </div>)}
        </div>
      </section>}

      <p className="process-foot-note">
        {uiText("Equivalent CLI commands:")} <code>rho ps</code>, <code>rho ps --prune --apply</code>{uiText(", and")} <code>rho restart --if-stale</code>{uiText(". Detached kernels time out automatically after 24 hours without an attached service.")}
      </p>
    </>}

    <dialog ref={confirmDialog} className="confirm" aria-labelledby="stop-proc-title" aria-describedby="stop-proc-body" onClose={() => setConfirmStop(null)}>
      {confirmStop && <>
        <h2 id="stop-proc-title">{uiText("Stop detached")} {roleLabel(confirmStop)}?</h2>
        <p id="stop-proc-body">
          PID {confirmStop.pid}{confirmStop.childPid ? (" " + uiText("(child {0})", confirmStop.childPid)) : ''} {uiText("for")} <strong>{shortPath(confirmStop.projectRoot)}</strong> {uiText("is currently detached. Stopping it ends that live session; unsaved in-memory variables will be lost.")}
        </p>
        <div className="dialog-actions">
          <button onClick={() => setConfirmStop(null)}>{uiText("Cancel")}</button>
          <HoldButton className="danger" durationMs={650} holdHint={uiText("Hold to stop…")} onConfirm={() => void stopEntry(confirmStop)}>{uiText("Hold to stop session")}</HoldButton>
        </div>
      </>}
    </dialog>

    <dialog ref={restartDialog} className="confirm" aria-labelledby="restart-svc-title" aria-describedby="restart-svc-body" onClose={() => setConfirmRestart(false)}>
      <h2 id="restart-svc-title">{uiText("Restart this Rho service?")}</h2>
      <p id="restart-svc-body">
        {uiText("Rho will stop PID")} {report?.currentPid} {uiText("and start the current disk build on the same port. Active supervised R/Python sessions stay alive across the restart.")}
      </p>
      <div className="dialog-actions">
        <button onClick={() => setConfirmRestart(false)}>{uiText("Cancel")}</button>
        <HoldButton className="primary" durationMs={620} holdHint={uiText("Hold to restart…")} onConfirm={() => void restartThisService(false)}>{uiText("Hold to restart Rho")}</HoldButton>
      </div>
    </dialog>
  </section>;
}
