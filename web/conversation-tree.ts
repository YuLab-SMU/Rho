// A navigation projection of recorded parent IDs; titles never imply ancestry.
export interface ConversationTreeEntry { id: string; parentId?: string | null; when: string; createdAt?: string }
export interface ConversationTreeNode<T extends ConversationTreeEntry> {
  item: T; children: ConversationTreeNode<T>[]; latestAt: string; size: number; parentUnavailable: boolean; parentClosed: boolean;
}
export function conversationTree<T extends ConversationTreeEntry>(entries: readonly T[], closed: ReadonlySet<string> = new Set()): ConversationTreeNode<T>[] {
  const nodes = new Map(entries.map(item => [item.id, { item, children: [], latestAt: item.when, size: 1, parentUnavailable: false, parentClosed: false } as ConversationTreeNode<T>]));
  const roots: ConversationTreeNode<T>[] = [];
  for (const node of nodes.values()) {
    const parentId = node.item.parentId;
    let parent = parentId ? nodes.get(parentId) : undefined;
    // Retain malformed or orphaned records as visible roots rather than dropping them or recursing forever.
    const seen = new Set([node.item.id]);
    let ancestor = parent;
    while (ancestor) {
      if (seen.has(ancestor.item.id)) { parent = undefined; break; }
      seen.add(ancestor.item.id);
      ancestor = ancestor.item.parentId ? nodes.get(ancestor.item.parentId) : undefined;
    }
    node.parentUnavailable = !!parentId && !parent;
    if (parent) parent.children.push(node); else roots.push(node);
  }
  const finish = (node: ConversationTreeNode<T>) => {
    node.children.forEach(finish);
    node.children.sort((a, b) => (a.item.createdAt ?? a.item.when).localeCompare(b.item.createdAt ?? b.item.when) || a.item.id.localeCompare(b.item.id));
    node.size = 1 + node.children.reduce((sum, child) => sum + child.size, 0);
    node.latestAt = node.children.reduce((latest, child) => child.latestAt > latest ? child.latestAt : latest, node.item.when);
  };
  // Closing a navigation entry keeps its records and promotes its visible descendants.
  // Project the complete tree so a closed parent is not misreported as a missing record.
  const visible = (node: ConversationTreeNode<T>): ConversationTreeNode<T>[] => {
    const children = node.children.flatMap(visible);
    return closed.has(node.item.id) ? children : [{ ...node, children, parentClosed: !!node.item.parentId && closed.has(node.item.parentId) }];
  };
  const open = roots.flatMap(visible);
  open.forEach(finish);
  return open.sort((a, b) => b.latestAt.localeCompare(a.latestAt) || a.item.id.localeCompare(b.item.id));
}
export function conversationAncestors(entries: readonly ConversationTreeEntry[], ids: readonly string[]): Set<string> {
  const parents = new Map(entries.map(item => [item.id, item.parentId])), result = new Set<string>();
  for (const id of ids) {
    const seen = new Set([id]);
    let parent = parents.get(id);
    while (parent && parents.has(parent) && !seen.has(parent)) {
      seen.add(parent); result.add(parent); parent = parents.get(parent);
    }
  }
  return result;
}
