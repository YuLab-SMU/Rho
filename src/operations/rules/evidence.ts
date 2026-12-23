export const evidence = {
  'evidence.export': { handler: 'evidence', stage: 'available', agent: 'explicit', local: true, paired: false, operator: true,
    queue: 'project', effect: 'file', activity: true, events: [] },
  'evidence.preview': { handler: 'evidence', stage: 'available', agent: 'explicit', local: true, paired: false, operator: true,
    queue: 'project', effect: 'read', activity: true, events: [] },
} as const;
