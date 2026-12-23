export const observation = {
  'observation.snapshot': { handler: 'observationSnapshot', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', order: 'operations', records: 'reconcile', effect: 'read', activity: true, events: ['operation.observed'] },
} as const;
