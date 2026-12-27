export const layout = {
  'layout.template.list': { handler: 'listLayoutTemplates', stage: 'service', agent: 'default', local: true, paired: true, operator: true,
    queue: 'service', effect: 'read', activity: true, events: [] },
  'layout.template.manage': { handler: 'manageLayoutTemplates', stage: 'service', agent: 'default', local: true, paired: false, operator: true,
    queue: 'service', effect: 'metadata', activity: true, events: [] },
  'layout.template.market': { handler: 'manageLayoutTemplateMarkets', stage: 'service', agent: 'never', local: true, paired: false, operator: true,
    queue: 'service', effect: 'native', activity: true, events: [] },
} as const;
