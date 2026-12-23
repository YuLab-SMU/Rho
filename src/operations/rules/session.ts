export const session = {
  'session.browser.pair': { handler: 'pairBrowser', stage: 'service', agent: 'never', local: false, paired: false, operator: true,
    queue: 'service', effect: 'metadata', activity: true, events: [] },
  'session.browser.revoke': { handler: 'pairBrowser', stage: 'service', agent: 'never', local: false, paired: false, operator: true,
    queue: 'service', effect: 'metadata', activity: true, events: [] },
  'session.connect': { handler: 'sessionConnect', stage: 'project', agent: 'never', local: true, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['activity.changed'] },
  'session.grant': { handler: 'sessionGrant', stage: 'project', agent: 'never', local: false, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['activity.changed'] },
  'session.instructions': { handler: 'sessionInstructions', stage: 'project', agent: 'never', local: true, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
} as const;
