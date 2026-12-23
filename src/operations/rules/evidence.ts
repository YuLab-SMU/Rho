export const evidence = {
  'evidence.export': { handler: 'evidence', stage: 'available', agent: 'never', local: true, paired: false, operator: true,
    queue: 'project', effect: 'file', activity: true, events: [] },
  'evidence.preview': { handler: 'evidence', stage: 'available', agent: 'never', local: true, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
} as const;
