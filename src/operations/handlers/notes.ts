import { requireThat } from '@rho-workspace/plugin-contracts';
import { handleNoteBranches } from '../../routes/note-branches.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function notesAppend(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  const { handleNotesAppend } = await import('../../routes/notes-append.js');
  const res = await handleNotesAppend(
    {
      project: p,
      principal,
      owners,
      workGraph: this.workGraph,
      emit: (proj, type, subject) => this.emit(proj, type, subject),
    },
    b,
  );
  this.graphSynthesizer.scheduleAuto(p);
  return res;
}

export async function branchNotes(this: ServicePorts, { method, principal, b, p, owners, capabilities }: ProjectCall) {
  requireThat(method === 'notes.branches' || method === 'notes.propose' || method === 'notes.merge', 'invalid', 'Unknown notes method.');
  if (method === 'notes.propose' && b.sources?.length) await capabilities.assertAvailable('resource.read', principal);
  const result = await handleNoteBranches(p, principal, owners, method, b, this.config.noteBranches);
  if (method !== 'notes.branches') await this.emit(p, 'notes.changed', b.changeId);
  return result;
}
