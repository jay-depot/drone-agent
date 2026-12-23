import type { DroneChatMessage } from 'drone-core';

export const SYSTEM_REMINDER_OPEN = '<system-reminder>';
export const SYSTEM_REMINDER_CLOSE = '</system-reminder>';

/** Join parts into one `<system-reminder>` block. Return null when empty. */
export function wrapSystemReminderContent(parts: string[]): string | null {
  const nonEmpty = parts
    .map(part => part.trim())
    .filter(part => part.length > 0);
  if (nonEmpty.length === 0) {
    return null;
  }
  return `${SYSTEM_REMINDER_OPEN}\n\n${nonEmpty.join('\n\n')}\n\n${SYSTEM_REMINDER_CLOSE}`;
}

/** Build the single trailing user message. Return null when there is no content. */
export function buildSystemReminderMessage(
  parts: string[]
): DroneChatMessage | null {
  const content = wrapSystemReminderContent(parts);
  return content ? { role: 'user', content } : null;
}
