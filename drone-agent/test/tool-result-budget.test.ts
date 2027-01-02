import { describe, expect, it } from 'vitest';
import {
  OMITTED_TOOL_RESULT_MARKER,
  applyBatchBudget,
} from '../src/runtime/tool-result-budget.js';

describe('applyBatchBudget', () => {
  it('walks results in document order and sheds the last past the budget', () => {
    const results = [
      { content: 'a'.repeat(400) },
      { content: 'b'.repeat(400) },
      { content: 'c'.repeat(400) },
    ];
    const omitted = applyBatchBudget(results, 150);
    expect(omitted).toBe(1);
    expect(results[0].content).not.toBe(OMITTED_TOOL_RESULT_MARKER);
    expect(results[1].content).toContain('[Output truncated');
    expect(results[2].content).toBe(OMITTED_TOOL_RESULT_MARKER);
  });

  it('caps the result that straddles the budget instead of omitting it', () => {
    const results = [
      { content: 'a'.repeat(400) },
      { content: 'b'.repeat(400) },
    ];
    const omitted = applyBatchBudget(results, 150);
    expect(omitted).toBe(0);
    expect(results[0].content).not.toContain(OMITTED_TOOL_RESULT_MARKER);
    expect(results[1].content).toContain('[Output truncated');
  });

  it('reports the correct omitted count', () => {
    const results = [
      { content: 'a'.repeat(800) },
      { content: 'b'.repeat(800) },
      { content: 'c'.repeat(800) },
      { content: 'd'.repeat(800) },
    ];
    expect(applyBatchBudget(results, 200)).toBe(3);
  });

  it('does nothing when the budget is 0', () => {
    const results = [{ content: 'x'.repeat(100_000) }];
    const before = results[0].content;
    expect(applyBatchBudget(results, 0)).toBe(0);
    expect(results[0].content).toBe(before);
  });

  it('does nothing when every result fits', () => {
    const results = [{ content: 'small' }, { content: 'tiny' }];
    expect(applyBatchBudget(results, 1000)).toBe(0);
    expect(results[0].content).toBe('small');
    expect(results[1].content).toBe('tiny');
  });
});
