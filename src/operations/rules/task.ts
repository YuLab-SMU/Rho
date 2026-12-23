export const task = {
  'task.map.declare': { handler: 'taskMap', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['task.map.changed'] },
  'task.map.present': { handler: 'taskMap', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['task.map.changed'] },
  'task.map.read': { handler: 'taskMap', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'task.map.respond': { handler: 'taskMap', stage: 'available', agent: 'never', local: true, paired: true, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['task.map.changed'] },
  'task.routing.put': { handler: 'taskRoutingPut', stage: 'selection', agent: 'never', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['task.routing.changed'] },
} as const;
