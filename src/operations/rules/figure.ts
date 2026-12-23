export const figure = {
  'figure.read': { handler: 'figureRead', stage: 'project', agent: 'default', local: true, paired: false, operator: true,
    queue: 'project', effect: 'read', activity: true, events: [] },
  'figure.select': { handler: 'figureSelect', stage: 'project', agent: 'default', local: true, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['figure.changed'] },
} as const;
