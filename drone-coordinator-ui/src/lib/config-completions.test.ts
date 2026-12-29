import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  ALLOWLIST_PATTERNS,
  computeKeySuggestions,
} from './config-completions';

/**
 * `ALLOWLIST_PATTERNS` is a hand-copied mirror of `UNDERLAY_ALLOWLIST` in
 * drone-core (this web package cannot import drone-core directly). This test
 * reads the drone-core source as text and asserts the two lists match, so the
 * copy cannot drift silently. The long-term fix is a shared module; until
 * then, this test is the guard.
 */
function readDroneCoreAllowlist(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../../drone-core/src/config-keys.ts'),
    'utf-8'
  );
  const match =
    /export const UNDERLAY_ALLOWLIST: string\[\] = \[([\s\S]*?)\];/.exec(
      source
    );
  if (!match) {
    throw new Error(
      'UNDERLAY_ALLOWLIST not found in drone-core config-keys.ts'
    );
  }
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
}

describe('ALLOWLIST_PATTERNS parity with drone-core', () => {
  it('matches UNDERLAY_ALLOWLIST exactly', () => {
    expect(ALLOWLIST_PATTERNS).toEqual(readDroneCoreAllowlist());
  });
});

describe('computeKeySuggestions', () => {
  it('with no existing keys and no patterns suggests nothing', () => {
    expect(computeKeySuggestions('providers', [], [])).toEqual([]);
  });

  it('suggests the wildcard-family stem for a prefix', () => {
    const suggestions = computeKeySuggestions(
      'providers',
      [],
      ALLOWLIST_PATTERNS
    );
    expect(suggestions).toContain('providers.');
    expect(suggestions.every(s => s.startsWith('providers'))).toBe(true);
  });

  it('unions existing keys with the allowlist patterns', () => {
    const suggestions = computeKeySuggestions(
      'llm',
      ['llm.reasoningLevel'],
      ALLOWLIST_PATTERNS
    );
    expect(suggestions).toContain('llm.active');
    expect(suggestions).toContain('llm.reasoningLevel');
  });

  it('drops an exact match for the current query', () => {
    const suggestions = computeKeySuggestions(
      'llm.active',
      ['llm.active'],
      ALLOWLIST_PATTERNS
    );
    expect(suggestions).not.toContain('llm.active');
  });

  it('caps results at 8', () => {
    const manyExisting = [
      'session.guardrail.a',
      'session.guardrail.b',
      'session.guardrail.c',
      'session.guardrail.d',
      'session.guardrail.e',
      'session.guardrail.f',
      'session.guardrail.g',
      'session.guardrail.h',
      'session.guardrail.i',
      'session.guardrail.j',
    ];
    expect(
      computeKeySuggestions('session.guardrail', manyExisting, []).length
    ).toBeLessThanOrEqual(8);
  });

  it('returns sorted, deduplicated suggestions', () => {
    const suggestions = computeKeySuggestions(
      'llm',
      ['llm.active', 'llm.active', 'llm.reasoningLevel'],
      ['llm.active', 'llm.reasoningLevel']
    );
    expect(suggestions).toEqual(['llm.active', 'llm.reasoningLevel']);
  });
});
