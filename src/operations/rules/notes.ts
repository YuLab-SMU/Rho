export const notes = {
  'notes.append': { handler: 'notesAppend', stage: 'project', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', effect: 'document', activity: true, events: ['document.changed', 'annotation.changed'] },
  'notes.branches': { handler: 'branchNotes', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'notes.merge': { handler: 'branchNotes', stage: 'available', agent: 'explicit', local: true, paired: true, operator: true,
    queue: 'project', effect: 'document', activity: true, events: ['notes.changed'] },
  'notes.propose': { handler: 'branchNotes', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['notes.changed'] },
} as const;
