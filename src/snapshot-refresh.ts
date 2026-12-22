import { digest } from '@rho-workspace/plugin-contracts';

type Event = { cursor: number; type: string; subject: string };

// Scope reuse to the actual caller-visible catalog. Ignore only the time of a
// native probe, retaining its result, method list, configuration and grants.
export function catalogDigest(catalog: { plugins: Array<{ nativeAvailability?: { checkedAt?: string } }> }) {
  const plugins = catalog.plugins.map(plugin => plugin.nativeAvailability
    ? { ...plugin, nativeAvailability: { ...plugin.nativeAvailability, checkedAt: undefined } } : plugin);
  return digest(JSON.stringify({ ...catalog, plugins }));
}

// Never advance a partial observation past an edit. The check covers everything
// since the client's last response, including events still queued on the wire.
export function onlyReadActivity(log: { cursor: number; events: Event[] }, after: number) {
  const count = log.cursor - after;
  if (count <= 0 || count > log.events.length) return false;
  return log.events.slice(-count).every((event, index) =>
    event.cursor === after + index + 1 && event.type === 'activity.changed' && event.subject === 'document.read');
}
