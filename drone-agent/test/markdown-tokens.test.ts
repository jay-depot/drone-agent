import { describe, expect, it } from 'vitest';
import {
  cellPadding,
  plainTextOfTokens,
  renderSeparatorRow,
  tableColumnWidths,
  unknownTokenFallback,
} from '../src/tui/shared/markdown-tokens.js';

describe('markdown-tokens', () => {
  describe('plainTextOfTokens', () => {
    it('joins nested text tokens', () => {
      const tokens = [
        { type: 'text', text: 'hello ' },
        {
          type: 'strong',
          text: 'bold',
          tokens: [{ type: 'text', text: 'bold' }],
        },
      ];
      expect(plainTextOfTokens(tokens)).toBe('hello bold');
    });

    it('returns an empty string for a non-array input', () => {
      expect(plainTextOfTokens(undefined)).toBe('');
    });
  });

  describe('tableColumnWidths', () => {
    it('uses the longest cell and enforces the minimum width', () => {
      expect(tableColumnWidths(['a', 'name'], [['bb', 'x']])).toEqual([3, 4]);
    });
  });

  describe('renderSeparatorRow', () => {
    it('builds a pipe row of dashes', () => {
      expect(renderSeparatorRow([3, 4])).toBe('| --- | ---- |');
    });
  });

  describe('cellPadding', () => {
    it('pads on the right for the default alignment', () => {
      expect(cellPadding(2, 5, null)).toEqual({ left: '', right: '   ' });
    });

    it('pads on the left for right alignment', () => {
      expect(cellPadding(2, 5, 'right')).toEqual({ left: '   ', right: '' });
    });

    it('splits the padding for center alignment', () => {
      expect(cellPadding(2, 5, 'center')).toEqual({ left: ' ', right: '  ' });
    });
  });

  describe('unknownTokenFallback', () => {
    it('returns the raw text of an unknown token', () => {
      expect(unknownTokenFallback({ type: 'mystery', raw: 'KEEP ME' })).toBe(
        'KEEP ME'
      );
    });

    it('returns null for an empty raw value', () => {
      expect(unknownTokenFallback({ type: 'mystery', raw: '   ' })).toBeNull();
    });

    it('returns null for a non-object token', () => {
      expect(unknownTokenFallback(null)).toBeNull();
    });
  });
});
