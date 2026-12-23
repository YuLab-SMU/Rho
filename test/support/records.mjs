import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { observeRecords, openRecords } from '../../dist/storage/migration.js';
import { ownerOf } from '../../dist/storage/layout.js';

export async function inspect(root, read) {
  const layout = await observeRecords({ root: await fs.realpath(root) });
  try { return await read(layout); } finally { await layout.store.close(); }
}

export async function withWriter(root, change) {
  const session = await openRecords({ root: await fs.realpath(root) });
  try { return await change(session.layout); } finally { await session.close(); }
}

// Simulate a crash or damaged owner state in disposable fixtures through the
// real writer, keeping the service unaware of the out-of-band change.
export function metadataFixture(layout, id) {
  const owner = layout.store.owner(ownerOf(id));
  return {
    read: () => layout.value(id),
    bytes: () => Buffer.from(JSON.stringify(layout.value(id)) + '\n'),
    async write(body) {
      const expected = owner.read('metadata', id)?.version ?? null;
      const result = await owner.commit({ changes: [{ kind: 'metadata', id, expected, body }] });
      assert.equal(result.state, 'committed');
    },
  };
}
export async function editConversation(root, id, edit) {
  await withWriter(root, async ({ conversations }) => {
    const entry = conversations.load(id), index = conversations.index();
    edit(entry, index);
    ++entry.version;
    await conversations.write(entry, 0);
    await conversations.replaceIndex(index);
  });
}
