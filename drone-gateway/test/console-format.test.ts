import { describe, expect, it } from 'vitest';
import {
  enforceReplyBudget,
  formatJson,
  formatList,
  truncationTail,
} from '../src/console/format.js';

describe('formatJson', () => {
  it('renders a fenced json block', () => {
    expect(formatJson({ a: 1 })).toBe('```json\n{\n  "a": 1\n}\n```');
  });

  it('renders arrays', () => {
    expect(formatJson([1, 2])).toBe('```json\n[\n  1,\n  2\n]\n```');
  });
});

describe('truncationTail', () => {
  it('is empty when nothing was truncated', () => {
    expect(truncationTail(5, 5, 0, 50)).toBe('');
    expect(truncationTail(6, 5, 0, 50)).toBe('');
  });

  it('reports the range and the paging flags for a short page', () => {
    expect(truncationTail(50, 2384, 0, 50)).toBe(
      '… 2334 more (showing 1 to 50 of 2384; use --limit/--offset)'
    );
  });

  it('reports the range for a middle page', () => {
    expect(truncationTail(10, 40, 10, 10)).toBe(
      '… 30 more (showing 11 to 20 of 40; use --limit/--offset)'
    );
  });

  it('reports an overrun when the offset is past the total', () => {
    expect(truncationTail(0, 2384, 3000, 50)).toBe(
      '… 2384 more (Overrun. 3000 > 2384. use --limit/--offset)'
    );
  });

  it('reports an overrun when the offset equals the total', () => {
    expect(truncationTail(0, 2384, 2384, 50)).toBe(
      '… 2384 more (Overrun. 2384 >= 2384. use --limit/--offset)'
    );
  });

  it('reports an overrun for a limit of 0', () => {
    expect(truncationTail(0, 2384, 0, 0)).toBe(
      '… 2384 more (Overrun. limit 0. use --limit/--offset)'
    );
  });
});

describe('formatList', () => {
  it('joins lines without a tail when complete', () => {
    expect(formatList(['a', 'b'], 2, 0, 50)).toBe('a\nb');
  });

  it('appends the tail when the page is short', () => {
    expect(formatList(['a'], 3, 0, 50)).toBe(
      'a\n… 2 more (showing 1 to 1 of 3; use --limit/--offset)'
    );
  });

  it('renders (none) for an empty list', () => {
    expect(formatList([], 0, 0, 50)).toBe('(none)');
  });
});

describe('enforceReplyBudget', () => {
  it('passes a reply at or under the budget unchanged', () => {
    expect(enforceReplyBudget('ok')).toBe('ok');
  });

  it('refuses a reply over the budget', () => {
    const refused = enforceReplyBudget('x'.repeat(20_001));
    expect(refused).toContain('Reply too large');
    expect(refused.length).toBeLessThan(20_001);
  });
});
