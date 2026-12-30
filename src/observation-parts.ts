// The wire names double as the allow-list for a selective snapshot.
// Empty lists wake readers outside the snapshot (e.g. Notebook).
export const snapshotParts = [
  'project', 'catalog', 'limits', 'documents', 'resources', 'operations', 'compositions', 'feedback',
  'presentation', 'interactions', 'taskMap', 'annotations', 'previews', 'contexts', 'conversations',
  'activity', 'agents', 'selection', 'bindings', 'host', 'observationIssues',
] as const;
export type SnapshotPart = typeof snapshotParts[number];
const operations = ['operations', 'host', 'resources', 'observationIssues'] as const;
const routing = ['compositions', 'presentation', 'bindings', 'feedback'] as const;
export const eventParts: Record<string, readonly SnapshotPart[]> = {
  'document.changed': ['documents'],
  'notes.changed': ['documents', 'resources', 'observationIssues'],
  'resource.changed': ['resources', 'observationIssues'],
  'operation.accepted': operations,
  'operation.observed': operations,
  'operation.cancel-requested': operations,
  'operation.delivery': operations,
  'annotation.changed': ['annotations'],
  'composition.changed': ['compositions', 'presentation', 'documents'],
  'view.closed': ['compositions', 'presentation'],
  'task.routing.changed': routing,
  'binding.changed': ['bindings', 'feedback'],
  'binding.native.changed': ['bindings', 'feedback'],
  'feedback.changed': ['bindings', 'feedback', 'annotations', 'documents'],
  'preview.changed': ['previews'],
  'selection.changed': ['selection', 'interactions'],
  'interaction.selection.changed': ['selection', 'interactions'],
  'task.map.changed': ['taskMap'],
  'context.changed': ['contexts'],
  'conversation.changed': ['conversations', 'agents'],
  'activity.changed': ['activity', 'agents'],
  'project.sources.changed': ['project', 'documents', 'resources', 'observationIssues'],
  'project.files.changed': [],
  'kernel.changed': ['agents'],
  'console.changed': [],
  'figure.changed': [],
  'skills.changed': [],
  'capability.changed': ['limits'],
};
