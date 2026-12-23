export const skills = {
  'skills.change': { handler: 'skillsChange', stage: 'project', agent: 'default', local: true, paired: false, operator: true,
    queue: 'project', effect: 'file', activity: true, events: ['skills.changed'] },
  'skills.list': { handler: 'skillsList', stage: 'project', agent: 'default', local: true, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'skills.read': { handler: 'skillsRead', stage: 'project', agent: 'default', local: true, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'skills.review': { handler: 'skillsReview', stage: 'project', agent: 'never', local: true, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['skills.changed'] },
  'skills.undo': { handler: 'skillsUndo', stage: 'project', agent: 'default', local: true, paired: false, operator: true,
    queue: 'project', effect: 'file', activity: true, events: ['skills.changed'] },
} as const;
