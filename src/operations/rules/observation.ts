export const observation = {
  'observation.snapshot': { handler: 'observationSnapshot', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'read', activity: true, events: [] },
} as const;
