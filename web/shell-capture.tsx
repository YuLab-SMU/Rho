import { uiText } from './i18n/messages.js';
import { useEffect, useState } from 'react';
import * as motion from 'motion/react-m';
import type { BrowserClient, BrowserConnection, ProjectSummary, WorkspaceSnapshot } from '../src/browser.js';
import { Icon } from './icons.js';
import type { Section } from './project.js';
import { humanError } from './shell-address.js';
import { easings } from './ui/index.js';

export type CaptureExportKind = 'shot' | 'stage' | 'replay-gif' | 'replay-mp4';

export type CaptureExportState = {
  busy: boolean;
  label: string;
  destination?: string;
  primaryPath?: string;
  format?: string;
  partialReason?: string;
  error?: string;
};

const exportPages = new Set([
  'overview', 'studio', 'graph', 'skills', 'review', 'agent',
  'settings', 'console', 'notebook', 'rho-skills', 'files', 'plugins',
]);

export function useCaptureExport({
  client,
  project,
  snapshot,
  link,
  screen,
  section,
  studioOpen,
  shownId,
  shownProcess,
  replayAt,
  agentOpen,
  notesOpen,
  onStart,
}: {
  client: BrowserClient;
  project: ProjectSummary | null;
  snapshot: WorkspaceSnapshot | null;
  link: BrowserConnection | null;
  screen: 'home' | 'project' | 'plugins' | 'processes';
  section: Section;
  studioOpen: boolean;
  shownId: string;
  shownProcess: string | null;
  replayAt: number | null;
  agentOpen: boolean;
  notesOpen: boolean;
  onStart?: () => void;
}) {
  const [captureExport, setCaptureExport] = useState<CaptureExportState | null>(null);
  useEffect(() => { setCaptureExport(null); }, [project?.id]);

  const canExportCapture = !link && !!snapshot?.catalog.operations.some(
    o => o.method === 'capture.export' && o.authorized && o.state === 'available',
  );

  async function runCaptureExport(kind: CaptureExportKind) {
    if (!project || !snapshot || !client) return;
    onStart?.();
    const labels = {
      shot: uiText("Snapshot (PNG)"),
      stage: uiText("Clean stage (PNG)"),
      'replay-gif': uiText("Replay GIF"),
      'replay-mp4': uiText("Replay MP4"),
    } as const;
    const label = labels[kind];
    setCaptureExport({ busy: true, label });
    const exportPage = (studioOpen ? 'studio' : screen === 'plugins' ? 'plugins' : exportPages.has(section) ? section : 'overview') as
      'overview' | 'studio' | 'graph' | 'skills' | 'review' | 'agent' | 'settings' | 'console' | 'notebook' | 'rho-skills' | 'files' | 'plugins';
    const currentPanel = (agentOpen ? 'agent' : notesOpen ? 'notes' : 'none') as 'none' | 'agent' | 'notes';
    const vw = Math.min(2560, Math.max(200, Math.round(innerWidth)));
    const vh = Math.min(1600, Math.max(200, Math.round(innerHeight)));
    try {
      const result = kind === 'shot' || kind === 'stage'
        ? await client.call('capture.export', {
            projectId: project.id,
            mode: 'shot',
            format: 'png',
            page: exportPage,
            ...(studioOpen && !shownProcess ? { workspace: shownId } : {}),
            ...(studioOpen && shownProcess ? { conversationId: shownProcess } : {}),
            ...(studioOpen && replayAt !== null ? { replayAt } : {}),
            panel: kind === 'stage' ? 'none' : currentPanel,
            chrome: kind === 'stage' ? 'stage' : 'full',
            viewport: { width: vw, height: vh },
            dpr: 2,
          })
        : await client.call('capture.export', {
            projectId: project.id,
            mode: 'replay',
            format: kind === 'replay-gif' ? 'gif' : 'mp4',
            ...(shownProcess ? { conversationId: shownProcess } : {}),
            granularity: 'chapter',
            panel: agentOpen ? 'agent' : 'none',
            chrome: 'full',
            width: kind === 'replay-gif' ? 1000 : 1280,
            fps: 10,
          });
      setCaptureExport({
        busy: false,
        label,
        destination: result.destination,
        primaryPath: result.outputs[0]?.path,
        format: result.outputs[0]?.format,
        partialReason: result.partial ? result.partialReason : undefined,
      });
    } catch (error) {
      const errObj = (error as { error?: { message?: string; details?: { next?: string } } })?.error;
      const msg = [errObj?.message ?? humanError(error), errObj?.details?.next].filter(Boolean).join(' ');
      setCaptureExport({ busy: false, label, error: msg });
    }
  }

  return {
    canExportCapture,
    captureExport,
    clearCaptureExport: () => setCaptureExport(null),
    runCaptureExport,
  };
}

export function CaptureExportBar({
  captureExport,
  onOpenPath,
  onDismiss,
}: {
  captureExport: CaptureExportState;
  onOpenPath: (path: string) => void;
  onDismiss: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.16, ease: easings.outExpo }}
      className={'offline-bar ' + (captureExport.error ? '' : 'notice-bar capture-export-bar')}
      role={captureExport.error ? 'alert' : 'status'}
    >
      <Icon name={captureExport.error ? 'offline' : captureExport.busy ? 'refresh' : 'check'} size={17} />
      <p>
        {captureExport.busy ? uiText("Exporting {0}…", captureExport.label)
          : captureExport.error ? uiText("{0} failed: {1}", captureExport.label, captureExport.error)
          : <>{uiText("Exported")} {captureExport.label} {uiText("to")} <code>{captureExport.primaryPath ?? captureExport.destination}</code>{captureExport.partialReason ? ` (${captureExport.partialReason})` : ''}</>}
      </p>
      {!captureExport.busy && captureExport.primaryPath && captureExport.format === 'png' && (
        <button onClick={() => onOpenPath(captureExport.primaryPath!)}>{uiText("Open")}</button>
      )}
      {!captureExport.busy && <button onClick={onDismiss}>{uiText("Dismiss")}</button>}
    </motion.div>
  );
}
