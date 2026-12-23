export const capture = {
  'capture.export': { handler: 'captureExport', stage: 'available', agent: 'never', local: true, paired: false, operator: true,
    queue: 'owner', effect: 'file', activity: true, events: [] },
  'visual.read': { handler: 'visualRead', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'owner', effect: 'read', activity: true, events: [] },
  'visual.session.sync': { handler: 'visualSessionSync', stage: 'available', agent: 'never', local: true, paired: false, operator: true,
    queue: 'direct', effect: 'read', activity: false, events: [] },
} as const;
