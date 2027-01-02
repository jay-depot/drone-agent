/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';

import {
  commandBlocks,
  contentFileBody,
  namedPlugins,
  readManifest,
} from './helpers.js';

/**
 * Commands and flags that the software no longer has. Content that names one
 * sends a reader down a path that silently no-ops or fails, so the gate fails
 * the build instead.
 */
const RETIRED = [
  {
    pattern: /--confirm-coordinator-fingerprint/,
    reason: 'drone-beacon has no such flag; use a pre-approval token',
  },
  {
    pattern: /--swarm\.[a-z]+/,
    reason:
      'the swarm plugin reads no namespaced flags; use --beacon-host/--beacon-port',
  },
  {
    pattern: /trust-coordinator/,
    reason: 'the /trust-coordinator slash command is retired',
  },
];

describe('bootstrap content truth', () => {
  it('contains no retired command or flag', async () => {
    const items = await readManifest();
    const hits: string[] = [];
    for (const item of items) {
      const body = await contentFileBody(item.file);
      for (const retired of RETIRED) {
        if (retired.pattern.test(body)) {
          hits.push(`${item.file}: ${retired.pattern} — ${retired.reason}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('names the persona plugin on every command that enables swarm', async () => {
    const items = await readManifest();
    const hits: string[] = [];
    for (const item of items) {
      const body = await contentFileBody(item.file);
      for (const block of commandBlocks(body)) {
        const named = namedPlugins(block);
        if (!named.has('swarm')) continue;
        if (named.has('persona')) continue;
        hits.push(
          `${item.file}: "--plugin swarm" without "--plugin persona" in: ${block.trim().split('\n')[0]}`
        );
      }
    }
    expect(hits).toEqual([]);
  });
});
