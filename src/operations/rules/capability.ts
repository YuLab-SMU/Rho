export const capability = {
  'capability.configure': { handler: 'capabilityConfigure', stage: 'contract', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['capability.changed'] },
  'capability.index': { handler: 'capabilityIndex', stage: 'contract', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'capability.list': { handler: 'capabilityList', stage: 'contract', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'capability.resolve': { handler: 'capabilityResolve', stage: 'contract', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'skill.list': { handler: 'skillList', stage: 'contract', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'skill.read': { handler: 'skillRead', stage: 'contract', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
} as const;
