export const feedback = {
  'feedback.read': { handler: 'feedback', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['feedback.changed'] },
  'feedback.status': { handler: 'feedback', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'read', activity: true, events: [] },
  'feedback.submit': { handler: 'feedback', stage: 'available', agent: 'explicit', local: true, paired: true, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['feedback.changed'] },
} as const;
