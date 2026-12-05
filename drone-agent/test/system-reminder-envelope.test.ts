import { describe, expect, it } from 'vitest';
import {
  buildSystemReminderMessage,
  SYSTEM_REMINDER_CLOSE,
  SYSTEM_REMINDER_OPEN,
  wrapSystemReminderContent,
} from '../src/shared/system-reminder-envelope.js';

describe('wrapSystemReminderContent', () => {
  it('joins parts with blank lines inside one tag pair', () => {
    expect(wrapSystemReminderContent(['a', 'b'])).toBe(
      '<system-reminder>\n\na\n\nb\n\n</system-reminder>'
    );
  });

  it('exposes the tag constants it renders with', () => {
    expect(SYSTEM_REMINDER_OPEN).toBe('<system-reminder>');
    expect(SYSTEM_REMINDER_CLOSE).toBe('</system-reminder>');
  });

  it('drops empty and whitespace-only parts', () => {
    expect(wrapSystemReminderContent(['', '   ', 'a'])).toBe(
      wrapSystemReminderContent(['a'])
    );
  });

  it('returns null for an empty list', () => {
    expect(wrapSystemReminderContent([])).toBeNull();
  });

  it('returns null when every part is empty', () => {
    expect(wrapSystemReminderContent(['', '  \n ', '\t'])).toBeNull();
  });
});

describe('buildSystemReminderMessage', () => {
  it('builds a single user message wrapping the parts', () => {
    expect(buildSystemReminderMessage(['a'])).toEqual({
      role: 'user',
      content: '<system-reminder>\n\na\n\n</system-reminder>',
    });
  });

  it('returns null for an empty list', () => {
    expect(buildSystemReminderMessage([])).toBeNull();
  });
});
