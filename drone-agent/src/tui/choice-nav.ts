/**
 * Move a picker selection. `current` is null when nothing is selected.
 * From null: 'up' selects the first item, 'down' selects the last item.
 * Otherwise the index wraps. Return the new index (never null).
 */
export function moveSelection(
  current: number | null,
  dir: 'up' | 'down',
  count: number
): number {
  if (count <= 0) return 0;
  if (current === null) return dir === 'up' ? 0 : count - 1;
  return dir === 'up' ? (current - 1 + count) % count : (current + 1) % count;
}
