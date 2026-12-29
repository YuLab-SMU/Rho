export const resource = {
  'resource.capture': { handler: 'resourceCapture', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['resource.changed'] },
  'resource.list': { handler: 'resourceList', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', order: 'operations', records: 'catalog', effect: 'read', activity: true, events: ['operation.observed', 'resource.changed'] },
  'resource.read': { handler: 'resourceRead', stage: 'contract', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'resource.register': { handler: 'resourceRegister', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['resource.changed'] },
  'resource.write': { handler: 'resourceWrite', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'file', activity: true, events: ['resource.changed', 'project.files.changed'] },
} as const;
