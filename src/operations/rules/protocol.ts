export const protocol = {
  'protocol.describe': { handler: 'protocolDescribe', stage: 'service', agent: 'explicit', local: true, paired: true, operator: true,
    queue: 'service', effect: 'read', activity: true, events: [] },
  'protocol.validate': { handler: 'protocolValidate', stage: 'service', agent: 'default', local: true, paired: true, operator: true,
    queue: 'service', effect: 'read', activity: true, events: [] },
} as const;
