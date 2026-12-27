export const stages = [1, 2, 3, 4] as const;
export type Format = typeof stages[number];
export const notebook = 'plugins/kernel/state.json';
export const activity = 'rho/activity.json', events = 'rho/events.json', index = 'rho/conversations/index.json';
export const conversation = /^rho\/conversations\/([a-zA-Z0-9_-]+)\.json$/;
export const operation = /^rho\/operations\/([0-9a-f]{64})\.json$/;
export function stageOf(name: string) {
  if (name === events || name === activity) return 1;
  if (name === notebook || /^plugins\/kernel\/history(?:\.pending)?\.json$/.test(name)) return 2;
  if (conversation.test(name)) return 3;
  if (/^rho\/(bindings|previews|selection|capabilities|interactions|task-map|task-routing|presentation|visibility|notes-branches|claims-ledger|feedback|presentation-witness)\.json$/.test(name)
    || /^rho\/(contexts|compositions|operations)\/[\w.-]+\.json$/.test(name)
    || /^rho\/evidence-exports\/[\w.:@-]{1,128}\.json$/.test(name)
    || /^plugins\/(documents\/[\w-]+\.(?:base|json)|annotations\/state\.json|(?:resources|pending-snapshots)\.json|console\/(?:commands|receipts|terminal-commands|retired)\.json|kernel\/(?:places|inspected-figures)\.json|skills\/changes\.json|figures\/(?:(?:revisions|occurrences|receipts)\/[\w.-]+\.json|selections\/[\w.-]+\/f-[\w-]+\.json|[\w-]+\/f-[\w-]+\.json|index\.json)|agent\/(?:delivery|native)\.json)$/.test(name)) return 4;
  return Infinity;
}
export function ownerOf(name: string) {
  if (name.startsWith('rho/')) return 'rho';
  const segment = name.split('/')[1];
  return segment.endsWith('.json') ? 'files' : segment;
}
