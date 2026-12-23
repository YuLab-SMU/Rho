export const context = {
  'context.create': { handler: 'contextCreate', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', order: 'operations', records: 'batch', effect: 'metadata', activity: true, events: ['operation.observed', 'context.changed'] },
  'context.read': { handler: 'contextRead', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'read', activity: true, events: ['context.changed'] },
} as const;
