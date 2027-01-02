/**
 * Unit tests for the pure picker-selection helper (ADR 335 D3).
 */

import { describe, expect, it } from 'vitest';
import { moveSelection } from '../src/tui/choice-nav.js';

describe('moveSelection', () => {
  it('returns 0 for an empty list', () => {
    expect(moveSelection(null, 'up', 0)).toBe(0);
    expect(moveSelection(0, 'down', 0)).toBe(0);
  });

  it('selects the first item on up from no selection', () => {
    expect(moveSelection(null, 'up', 3)).toBe(0);
  });

  it('selects the last item on down from no selection', () => {
    expect(moveSelection(null, 'down', 3)).toBe(2);
  });

  it('wraps at both ends once a selection exists', () => {
    expect(moveSelection(0, 'up', 3)).toBe(2);
    expect(moveSelection(2, 'down', 3)).toBe(0);
    expect(moveSelection(0, 'down', 3)).toBe(1);
    expect(moveSelection(2, 'up', 3)).toBe(1);
  });
});
