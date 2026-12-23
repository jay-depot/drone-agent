import type { DroneChatMessage } from 'drone-core';
import { wrapSystemReminderContent } from '../shared/system-reminder-envelope.js';

/**
 * Framing line prepended to a `/btw` side question. The copied context is sent
 * verbatim (including any prose that references tools), but the side-query runs
 * with no tools available — this line tells the model to answer in prose rather
 * than attempting a tool call it cannot make.
 */
export const ASIDE_FRAMING =
  'SIDE QUESTION (aside): the user is asking a question about the conversation ' +
  'above. Answer it directly and concisely in prose. No tools are available in ' +
  'this context, so do not attempt to call one.';

/**
 * Assemble the message array for a `/btw` side-query: the current context
 * (header system messages, session turns) with the framed question appended as
 * a single final user turn. The footer content is reminder-wrapped and folded
 * into the question's single final user message instead of being appended as
 * its own message. Pure — the caller owns sending the result to the LLM and
 * discarding it.
 */
export function buildAsideMessages(opts: {
  header: DroneChatMessage[];
  sessionMessages: DroneChatMessage[];
  footer: DroneChatMessage[];
  question: string;
}): DroneChatMessage[] {
  const reminder = wrapSystemReminderContent([
    opts.footer.map(message => message.content).join('\n\n'),
  ]);
  const body = `${ASIDE_FRAMING}\n\n${opts.question}`;
  return [
    ...opts.header,
    ...opts.sessionMessages,
    { role: 'user', content: reminder ? `${reminder}\n\n${body}` : body },
  ];
}
