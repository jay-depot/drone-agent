import { describe, expect, it } from 'vitest';

/*
 * The wiki routes read the knowledge-base directory through a bare
 * `drone-swarm-common` import. The wiki tests set it through a relative
 * source import. If these specifiers resolve to different module instances,
 * the set call does not reach the route, and a test run writes into an
 * in-repo knowledge-base/ directory. This test fails in that case.
 */
describe('drone-swarm-common module identity', () => {
  it('resolves the relative, bare, and subpath imports to one instance', async () => {
    const relative = await import('../../drone-swarm-common/src/index.js');
    const bare = await import('drone-swarm-common');
    const subpath = await import('drone-swarm-common/wiki-storage');

    expect(relative.setKnowledgeBaseDir).toBe(bare.setKnowledgeBaseDir);
    expect(subpath.setKnowledgeBaseDir).toBe(bare.setKnowledgeBaseDir);
  });
});
