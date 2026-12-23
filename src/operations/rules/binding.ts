export const binding = {
  'binding.activity': { handler: 'bindingActivity', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: false, events: [] },
  'binding.activity.append': { handler: 'bindingActivity', stage: 'available', agent: 'explicit', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['binding.native.changed'] },
  'binding.close': { handler: 'binding', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['binding.changed'] },
  'binding.list': { handler: 'bindingList', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'observe', effect: 'read', activity: true, events: [] },
  'binding.open': { handler: 'binding', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', records: 'batch', effect: 'metadata', activity: true, events: ['binding.changed'] },
} as const;
