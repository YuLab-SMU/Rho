export const graph = {
  'graph.digest': { handler: 'graphDigest', stage: 'project', agent: 'default', local: false, paired: false, operator: true,
    queue: 'compute', effect: 'read', activity: true, events: [] },
  'graph.read': { handler: 'graphRead', stage: 'project', agent: 'default', local: true, paired: true, operator: true,
    queue: 'compute', effect: 'read', activity: true, events: [] },
} as const;
