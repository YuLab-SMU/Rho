import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import { motion } from 'motion/react';
import type { BrowserClient, ProjectSummary } from '../src/browser.js';
import { projectName as name } from './home.js';
import { Icon } from './icons.js';
import { humanError, type Place } from './shell-address.js';
import type { ShellNoticeSetter } from './shell-collab.js';
import { easings, HoldButton } from './ui/index.js';

export type RunningCounts = { conversations: number; sessions: number; terminals: number; commands: number };

export type RemovingProjectState = {
  project: ProjectSummary;
  running: RunningCounts;
  busy: boolean;
  problem: string;
};

export type RemovedProjectState = {
  project: ProjectSummary;
  stopped: RunningCounts;
};

export function runningWords(n: RunningCounts) {
  return ([
    [n.conversations, 'Agent answering', 'Agents answering'],
    [n.sessions, 'live session', 'live sessions'],
    [n.terminals, 'terminal', 'terminals'],
    [n.commands, 'running command', 'running commands'],
  ] as const)
    .filter(([count]) => count)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
    .join(', ');
}

// Removing a project takes it off Rho's list: a project is a folder, and its folder and files are
// not touched. What Rho runs in it (an Agent answering, live sessions, terminals, commands) is
// counted by the service first; the person is asked before each is stopped. Undo lists it again.
export function useProjectRemoval({
  client,
  currentProjectRef,
  placesRef,
  setProjects,
  setNotice,
  leaveProject,
}: {
  client: BrowserClient;
  currentProjectRef: MutableRefObject<ProjectSummary | null>;
  placesRef: MutableRefObject<Map<string, Place>>;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setNotice: ShellNoticeSetter;
  leaveProject: () => void;
}) {
  const [removing, setRemoving] = useState<RemovingProjectState | null>(null);
  const [removedProject, setRemovedProject] = useState<RemovedProjectState | null>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (removing) {
      if (!removeDialog.current?.open) removeDialog.current?.showModal();
    } else if (removeDialog.current?.open) {
      removeDialog.current.close();
    }
  }, [!!removing]);

  useEffect(() => {
    if (!removedProject) return;
    const timer = setTimeout(() => setRemovedProject(null), 15000);
    return () => clearTimeout(timer);
  }, [removedProject]);

  function removeProject(target: ProjectSummary, stop = false) {
    if (stop) setRemoving(now => now && { ...now, busy: true, problem: '' });
    client.call('project.remove', { projectId: target.id, ...(stop ? { stop: true } : {}) }).then(result => {
      setRemoving(null);
      setNotice('');
      placesRef.current.delete(target.id);
      setProjects(list => list.filter(p => p.id !== target.id));
      if (currentProjectRef.current?.id === target.id) leaveProject();
      setRemovedProject({ project: result.project, stopped: result.stopped });
    }, e => {
      const error = (e as { error?: { kind?: string; message?: string; details?: { running?: RunningCounts } } }).error;
      if (error?.kind === 'conflict' && error.details?.running) {
        setRemoving({ project: target, running: error.details.running, busy: false, problem: stop ? error.message ?? '' : '' });
      } else {
        // A page newer than the service it is in front of asks for an operation the service lacks.
        setRemoving(null);
        setNotice(
          error?.message === 'Unknown API operation.'
            ? 'This Rho service is older than this page and does not remove projects yet. Restart Rho to use it.'
            : name(target) + ' was not removed. ' + (error?.message ?? humanError(e)),
          'global',
        );
        // What the service lists now, in case the project was already gone from it.
        void client.call('project.list', {}).then(list => {
          setProjects(list);
          if (currentProjectRef.current && !list.some(p => p.id === currentProjectRef.current!.id)) leaveProject();
        }, () => {});
      }
    });
  }

  function restoreProject() {
    const removed = removedProject;
    setRemovedProject(null);
    if (!removed) return;
    client.call('project.restore', { projectId: removed.project.id })
      .then(() => client.call('project.list', {}))
      .then(setProjects, e => setNotice(
        name(removed.project) + ' could not be listed again. ' + ((e as { error?: { message?: string } }).error?.message ?? humanError(e)),
        'global',
      ));
  }

  return {
    removing,
    setRemoving,
    removedProject,
    setRemovedProject,
    removeDialog,
    removeProject,
    restoreProject,
  };
}

export function RemovedProjectBar({
  removedProject,
  onRestore,
  onDismiss,
}: {
  removedProject: RemovedProjectState;
  onRestore: () => void;
  onDismiss: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.16, ease: easings.outExpo }}
      className="offline-bar notice-bar"
      role="status"
    >
      <Icon name="info" size={17} />
      <p>
        {name(removedProject.project)} is removed from Rho
        {runningWords(removedProject.stopped) ? ', with ' + runningWords(removedProject.stopped) + ' stopped' : ''}.
        {' '}Its folder and files are as they were.
      </p>
      <button onClick={onRestore}>Undo</button>
      <button className="shell-quiet" aria-label="Dismiss" onClick={onDismiss}><Icon name="close" size={14} /></button>
    </motion.div>
  );
}

export function RemoveProjectDialog({
  dialogRef,
  removing,
  onCancel,
  onConfirm,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  removing: RemovingProjectState | null;
  onCancel: () => void;
  onConfirm: (project: ProjectSummary) => void;
}) {
  return (
    <dialog
      ref={dialogRef}
      className="confirm"
      aria-labelledby="remove-title"
      aria-describedby="remove-body"
      onCancel={event => { if (removing?.busy) event.preventDefault(); }}
      onClose={onCancel}
    >
      {removing && (
        <>
          <h2 id="remove-title">Remove {name(removing.project)} from Rho?</h2>
          <p id="remove-body">
            Rho is running work in it: {runningWords(removing.running)}. Removing the project stops{' '}
            {removing.running.conversations + removing.running.sessions + removing.running.terminals + removing.running.commands === 1 ? 'it' : 'each'}
            {removing.running.sessions ? ', and the values in a stopped session are gone' : ''}.
            {' '}The folder and its files are not touched.
          </p>
          {removing.problem && <p className="inline-error" role="alert">{removing.problem}</p>}
          <div className="dialog-actions">
            <button disabled={removing.busy} onClick={onCancel}>Cancel</button>
            <HoldButton
              className="danger"
              durationMs={700}
              holdHint="Hold to stop & remove…"
              loading={removing.busy}
              loadingLabel="Stopping…"
              onConfirm={() => onConfirm(removing.project)}
            >
              Hold to stop &amp; remove
            </HoldButton>
          </div>
        </>
      )}
    </dialog>
  );
}
