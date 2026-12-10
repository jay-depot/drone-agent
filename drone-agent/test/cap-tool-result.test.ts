import { describe, expect, it } from 'vitest';
import {
  capToolResultContent,
  resolveTokenBudget,
  resolveToolResultBudget,
} from '../src/runtime/cap-tool-result.js';

describe('capToolResultContent', () => {
  it('caps a large string and appends a truncation note', () => {
    const content = 'x'.repeat(4000);
    const out = capToolResultContent(content, 100);
    expect(out.length).toBeLessThan(content.length);
    expect(out).toContain('[Output truncated at ~100 tokens');
    expect(out).toContain('Full output was ~1000 tokens');
  });

  it('passes a small string through unchanged', () => {
    const content = 'a short result';
    expect(capToolResultContent(content, 100)).toBe(content);
  });

  it('passes everything through when the budget is 0', () => {
    const content = 'x'.repeat(1_000_000);
    expect(capToolResultContent(content, 0)).toBe(content);
  });

  it('passes everything through for a negative budget', () => {
    const content = 'x'.repeat(1_000_000);
    expect(capToolResultContent(content, -5)).toBe(content);
  });
});

describe('resolveTokenBudget', () => {
  it('returns a percentage of the context window, floored', () => {
    expect(resolveTokenBudget(1000, 15)).toBe(150);
    expect(resolveTokenBudget(333, 15)).toBe(49);
  });

  it('returns 0 for a percentage of 0 or less (disabled)', () => {
    expect(resolveTokenBudget(1000, 0)).toBe(0);
    expect(resolveTokenBudget(1000, -1)).toBe(0);
  });

  it('never returns fewer than 1 token for an enabled cap', () => {
    expect(resolveTokenBudget(1, 1)).toBe(1);
  });
});

describe('resolveToolResultBudget', () => {
  it('defaults the percentage to 15 when the key is absent', () => {
    expect(resolveToolResultBudget({ contextWindowTokens: 1000 })).toBe(150);
  });

  it('honours an explicit maxToolResultTokensPercent', () => {
    expect(
      resolveToolResultBudget({
        contextWindowTokens: 1000,
        maxToolResultTokensPercent: 40,
      })
    ).toBe(400);
  });

  it('returns 0 when the cap is disabled', () => {
    expect(
      resolveToolResultBudget({
        contextWindowTokens: 1000,
        maxToolResultTokensPercent: 0,
      })
    ).toBe(0);
  });
});
