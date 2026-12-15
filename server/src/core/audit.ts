/** Pure helpers for audit diffs (unit-tested). */

const IGNORED = new Set(['updatedAt', 'createdAt']);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

/** Keys whose values differ between before and after (timestamps ignored). */
export function changedKeys(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => !IGNORED.has(k) && !same(before?.[k], after?.[k])).sort();
}

export function summarize(
  op: 'create' | 'update' | 'delete',
  label: string,
  entityType: string,
  keys: string[],
): string {
  const noun = entityType.replace(/_/g, ' ');
  if (op === 'create') return `Created ${noun} "${label}"`;
  if (op === 'delete') return `Deleted ${noun} "${label}"`;
  if (!keys.length) return `Touched ${noun} "${label}" (no changes)`;
  const shown = keys.slice(0, 4).join(', ');
  return `Updated ${noun} "${label}": ${shown}${keys.length > 4 ? ` +${keys.length - 4} more` : ''}`;
}
