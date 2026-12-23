export const interaction = {
  'interaction.selection.read': { handler: 'interactionSelectionRead', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'read', activity: true, events: [] },
  'interaction.selection.set': { handler: 'interactionSelectionSet', stage: 'available', agent: 'default', local: true, paired: true, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['interaction.selection.changed'] },
  'selection.set': { handler: 'selectionSet', stage: 'available', agent: 'default', local: false, paired: false, operator: true,
    queue: 'project', effect: 'metadata', activity: true, events: ['selection.changed'] },
} as const;
