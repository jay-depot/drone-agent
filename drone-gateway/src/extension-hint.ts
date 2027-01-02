/**
 * The swarm extension hint stamped onto a spawned agent session.
 *
 * Format: `<extensionId>:<adapterId>:<conversationId>`.
 *
 * The adapter id carries which adapter spawned the session, so a conversation
 * configured on more than one adapter (e.g. a shared room) still resolves to
 * the correct one. Compose and parse live in this one module so the rule is
 * stated once.
 */

/** Compose the extension hint stamped on a spawned agent session. */
export function composeExtensionHint(
  prefix: string,
  adapterId: string,
  conversationId: string
): string {
  return `${prefix}:${adapterId}:${conversationId}`;
}

export type ParsedExtensionHint =
  | { ok: true; adapterId: string; conversationId: string }
  | { ok: false; reason: 'foreign' | 'malformed' };

/**
 * Parse an extension hint back into its adapter and conversation.
 *
 * Split the remainder on the FIRST colon only: a Matrix conversation id
 * contains colons (`!room:server`), so a plain `split(':')` would corrupt it.
 * A hint whose prefix does not match is `foreign` (another extension). A hint
 * whose remainder has no colon is `malformed` (no adapter id).
 */
export function parseExtensionHint(
  prefix: string,
  hint: string
): ParsedExtensionHint {
  const head = `${prefix}:`;
  if (!hint.startsWith(head)) return { ok: false, reason: 'foreign' };
  const rest = hint.slice(head.length);
  const sep = rest.indexOf(':');
  if (sep < 0) return { ok: false, reason: 'malformed' };
  return {
    ok: true,
    adapterId: rest.slice(0, sep),
    conversationId: rest.slice(sep + 1),
  };
}
