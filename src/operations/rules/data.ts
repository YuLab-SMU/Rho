export const data = {
  'data.compare': { handler: 'dataCompare', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['resource.changed'] },
  'data.diff': { handler: 'dataDiff', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'compute', effect: 'read', activity: true, events: [] },
  'data.page': { handler: 'dataPage', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'compute', effect: 'read', activity: true, events: [] },
  'data.plot': { handler: 'dataPlot', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'compute', effect: 'read', activity: true, events: [] },
  'media.describe': { handler: 'mediaDescribe', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'object.read': { handler: 'objectRead', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
} as const;
