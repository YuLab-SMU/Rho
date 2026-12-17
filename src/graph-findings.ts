// These are differences between recorded bytes. No value is inferred from
// prose and no observation is treated as a citation or a human decision.
export function changedFields(left: string, right: string) {
  const a = JSON.parse(left), b = JSON.parse(right);
  if (![a, b].every(value => value && typeof value === 'object' && !Array.isArray(value))) return [];
  return Object.keys(a).filter(field => {
    if (!Object.hasOwn(b, field) || Object.is(a[field], b[field])) return false;
    return [a[field], b[field]].every(value => ['number', 'boolean', 'string'].includes(typeof value) &&
      (typeof value !== 'number' || (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)));
  }).map(field => ({ field, earlier: JSON.stringify(a[field]), later: JSON.stringify(b[field]) }));
}

// A literal, single-token equality in the note can be checked against a
// named column. Do not interpret inequalities, expressions or natural prose.
export function literalAssignment(text: string) {
  const match = text.match(/\b([A-Za-z_]\w*)\s*=\s*([A-Za-z_][\w-]*)(?=\s|[,;)]|\.(?:\s|$)|$)/);
  return match ? { field: match[1]!, value: match[2]! } : null;
}
