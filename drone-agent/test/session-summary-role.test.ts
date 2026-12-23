import { describe, expect, it } from 'vitest';
import { toAnthropicRequestParts } from '../src/plugins/anthropic/anthropic-adapter.js';
import { buildRequestMessages } from '../src/runtime/turn-utils.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { wrapSessionSummaryContent } from '../src/shared/session-summary-envelope.js';

const SUMMARY = wrapSessionSummaryContent({
  summary: 'We refactored the compaction plugin.',
  turns: 7,
  summarizedAt: '2026-12-20T18:00:00.000Z',
});

describe('session-summary never reaches the instruction channel', () => {
  it('is NOT folded into the Anthropic request.system parameter', () => {
    // The regression that motivated the whole change: compaction output used to
    // be stored as a system message, and the Anthropic adapter concatenates
    // every system message into `request.system` — putting model-generated
    // recollection in the same channel as operator instructions.
    const session = createSessionManager();
    session.prependHeadTurn(SUMMARY, { kind: 'summary' });
    session.appendUserMessage('carry on');

    const request = toAnthropicRequestParts({
      messages: buildRequestMessages(session.getTurns()),
      maxTokens: 1024,
      model: 'claude-sonnet-4-5',
    });

    expect(request.system ?? '').not.toContain('<session-summary');
    expect(request.system ?? '').not.toContain(
      'We refactored the compaction plugin'
    );
  });

  it('still carries genuine system instructions in request.system', () => {
    const session = createSessionManager();
    session.prependHeadTurn(SUMMARY, { kind: 'summary' });

    const request = toAnthropicRequestParts({
      messages: [
        { role: 'system', content: 'You are druid.' },
        ...buildRequestMessages(session.getTurns()),
      ],
      maxTokens: 1024,
      model: 'claude-sonnet-4-5',
    });

    expect(request.system).toContain('You are druid.');
  });

  it('sends the summary as an ordinary user turn', () => {
    const session = createSessionManager();
    session.prependHeadTurn(SUMMARY, { kind: 'summary' });
    session.appendUserMessage('carry on');

    const request = toAnthropicRequestParts({
      messages: buildRequestMessages(session.getTurns()),
      maxTokens: 1024,
      model: 'claude-sonnet-4-5',
    });

    const first = request.messages[0];
    expect(first.role).toBe('user');
    expect(JSON.stringify(first.content)).toContain('<session-summary');
  });
});

describe('wrapSessionSummaryContent', () => {
  it('emits both attributes when supplied', () => {
    expect(SUMMARY).toBe(
      '<session-summary turns="7" summarized-at="2026-12-20T18:00:00.000Z">\n\n' +
        'We refactored the compaction plugin.\n\n</session-summary>'
    );
  });

  it('omits attributes that are undefined rather than emitting "undefined"', () => {
    const bare = wrapSessionSummaryContent({ summary: 'just text' });
    expect(bare).toBe('<session-summary>\n\njust text\n\n</session-summary>');
    expect(bare).not.toContain('undefined');
  });
});
