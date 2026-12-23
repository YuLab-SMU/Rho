import { operationRule } from './operations/definitions.js';

export function agentAccess(method: string) {
  return operationRule(method)?.agent ?? 'never';
}

// Only a complete known profile can stand in for a missing defaultGrant flag.
// These historical sets stay fixed when a new operation is added. A reduced
// installation or an unrecognized combination keeps its original permissions.
const v2 = [
  'action.cancel', 'action.export', 'action.list', 'action.lookup', 'action.observe', 'action.output',
  'action.retry', 'action.submit', 'annotation.create', 'annotation.list', 'annotation.read',
  'annotation.reply', 'artifact.check', 'binding.activity', 'binding.close', 'binding.list',
  'binding.open', 'capability.configure', 'capability.index', 'capability.list', 'capability.resolve',
  'composition.apply', 'composition.put', 'composition.read', 'composition.undo', 'console.events',
  'console.list', 'console.output', 'context.create', 'context.read', 'data.compare', 'data.page',
  'data.plot', 'document.abandonSave', 'document.change.read', 'document.edit', 'document.history',
  'document.open', 'document.read', 'document.revert', 'document.save', 'document.undo',
  'document.undoOwn', 'feedback.read', 'feedback.status', 'interaction.selection.read',
  'interaction.selection.set', 'kernel.events', 'kernel.inspect', 'kernel.interrupt',
  'kernel.place.check', 'kernel.place.copy', 'kernel.place.list', 'kernel.place.set', 'kernel.places',
  'kernel.plot', 'kernel.read', 'kernel.run', 'kernel.server.skill', 'kernel.servers', 'media.describe',
  'object.read', 'observation.snapshot', 'project.entries', 'protocol.validate', 'requirements.check',
  'resource.capture', 'resource.list', 'resource.read', 'resource.register', 'selection.set',
  'skills.change', 'skills.list', 'skills.read', 'skills.undo', 'task.map.declare', 'task.map.present',
  'task.map.read', 'view.close', 'view.protection.set', 'workspace.export', 'workspace.save',
];
const v5 = [
  ...v2, 'extension.call', 'extension.content', 'extension.describe', 'extension.list', 'extension.read',
];
const v7 = [
  ...v5, 'composition.delete', 'figure.read', 'figure.select',
];
const v10 = [
  ...v7, 'console.terminal.close', 'console.terminal.commands', 'console.terminal.list',
  'console.terminal.open', 'console.terminal.output', 'console.terminal.screen', 'console.terminal.write',
  'kernel.complete',
];
const v13 = [
  ...v10, 'graph.read', 'kernel.checkpoint',
];
const beforeReconciliation = [
  ...v13, 'annotation.delete', 'annotation.update', 'graph.digest', 'notes.append', 'notes.branches',
  'notes.propose', 'project.paths', 'skill.list', 'skill.read', 'visual.read', 'workspace.preview.clear',
  'workspace.preview.set',
];
const legacyProfiles = [
  v2, v5, v7, v10, v13,
  beforeReconciliation.filter(m => !['skill.list', 'skill.read', 'graph.read'].includes(m)),
  beforeReconciliation.filter(m => m !== 'project.paths'),
].map(methods => new Set(methods));

export function isLegacyDefault(methods: string[]) {
  const actual = new Set(methods);
  return legacyProfiles.some(profile => profile.size === actual.size && [...profile].every(m => actual.has(m)));
}
