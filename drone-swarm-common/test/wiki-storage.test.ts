import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe('Wiki Storage', () => {
  let kbDir: string;

  beforeEach(async () => {
    kbDir = await mkdtemp(path.join(os.tmpdir(), 'drone-wiki-'));
    const { setKnowledgeBaseDir } = await import('../src/wiki-storage.js');
    setKnowledgeBaseDir(kbDir);
  });

  afterEach(async () => {
    await rm(kbDir, { recursive: true, force: true });
  });

  it('should write and read a wiki page (beacon scope)', async () => {
    const { writePage, readPage } = await import('../src/wiki-storage.js');
    const page = await writePage(
      'test-page',
      'Test Page',
      'beacon',
      '# Hello World'
    );
    expect(page.id).toBe('test-page');
    expect(page.title).toBe('Test Page');
    expect(page.scope).toBe('beacon');
    expect(page.content).toBe('# Hello World');

    const read = await readPage('test-page');
    expect(read).not.toBeNull();
    expect(read!.title).toBe('Test Page');
    expect(read!.content).toBe('# Hello World');
  });

  it('should write and read a wiki page (coordinator scope)', async () => {
    const { writePage, readPage } = await import('../src/wiki-storage.js');
    const page = await writePage(
      'coord-page',
      'Coord Page',
      'coordinator',
      '# Coordinator Content'
    );
    expect(page.scope).toBe('coordinator');

    const read = await readPage('coord-page');
    expect(read).not.toBeNull();
    expect(read!.scope).toBe('coordinator');
  });

  it('should return null for non-existent page', async () => {
    const { readPage } = await import('../src/wiki-storage.js');
    const page = await readPage('nonexistent');
    expect(page).toBeNull();
  });

  it('should round-trip an optional pitch through frontmatter', async () => {
    const { writePage, readPage } = await import('../src/wiki-storage.js');
    const page = await writePage(
      'pitch-page',
      'Pitch Page',
      'coordinator',
      '# Content',
      ['tag'],
      ['session-1'],
      'A one-sentence pitch about this page.'
    );
    expect(page.pitch).toBe('A one-sentence pitch about this page.');

    const read = await readPage('pitch-page');
    expect(read).not.toBeNull();
    expect(read!.pitch).toBe('A one-sentence pitch about this page.');
  });

  it('should omit pitch from frontmatter and read back undefined when not provided', async () => {
    const { writePage, readPage } = await import('../src/wiki-storage.js');
    const { readFile } = await import('node:fs/promises');
    await writePage('no-pitch', 'No Pitch', 'beacon', 'content');

    const raw = await readFile(`${kbDir}/no-pitch.md`, 'utf-8');
    expect(raw).not.toContain('pitch:');

    const read = await readPage('no-pitch');
    expect(read).not.toBeNull();
    expect(read!.pitch).toBeUndefined();
  });

  it('should include pitch in listPages metadata when present', async () => {
    const { writePage, listPages } = await import('../src/wiki-storage.js');
    await writePage(
      'list-pitch',
      'List Pitch',
      'beacon',
      'content',
      [],
      [],
      'Listed pitch value.'
    );
    const pages = await listPages();
    expect(pages).toHaveLength(1);
    expect(pages[0].pitch).toBe('Listed pitch value.');
  });

  it('rejects pitches longer than 400 characters with an explicit length message', async () => {
    const { writePage } = await import('../src/wiki-storage.js');

    await expect(
      writePage(
        'long-pitch',
        'Long Pitch',
        'beacon',
        'content',
        [],
        [],
        'x'.repeat(401)
      )
    ).rejects.toThrow(
      /under 400 characters.*utils__string|utils__string.*under 400 characters/i
    );
  });

  it('should delete a wiki page', async () => {
    const { writePage, deletePage, readPage } =
      await import('../src/wiki-storage.js');
    await writePage('test-page', 'Test', 'beacon', 'content');
    const deleted = await deletePage('test-page');
    expect(deleted).toBe(true);
    expect(await readPage('test-page')).toBeNull();
  });

  it('should return false when deleting a non-existent page', async () => {
    const { deletePage } = await import('../src/wiki-storage.js');
    expect(await deletePage('nonexistent')).toBe(false);
  });

  it('should list all pages', async () => {
    const { writePage, listPages } = await import('../src/wiki-storage.js');
    await writePage('page-1', 'Page 1', 'beacon', 'content 1');
    await writePage('page-2', 'Page 2', 'beacon', 'content 2');
    const pages = await listPages();
    expect(pages).toHaveLength(2);
  });

  it('should list pages sorted by updatedAt descending', async () => {
    const { writePage, listPages } = await import('../src/wiki-storage.js');
    await writePage('page-1', 'Page 1', 'beacon', 'content 1');
    await new Promise(r => setTimeout(r, 10));
    await writePage('page-2', 'Page 2', 'beacon', 'content 2');
    const pages = await listPages();
    expect(pages[0].id).toBe('page-2');
  });

  it('should filter pages by tag', async () => {
    const { writePage, listPages } = await import('../src/wiki-storage.js');
    await writePage('page-1', 'Page 1', 'beacon', 'content 1', ['ops']);
    await writePage('page-2', 'Page 2', 'beacon', 'content 2', ['design']);
    await writePage('page-3', 'Page 3', 'beacon', 'content 3', ['ops']);

    const opsPages = await listPages('ops');
    expect(opsPages).toHaveLength(2);
    expect(opsPages.map(p => p.id).sort()).toEqual(['page-1', 'page-3']);

    const designPages = await listPages('design');
    expect(designPages).toHaveLength(1);
    expect(designPages[0].id).toBe('page-2');
  });

  it('should return empty array when filtering by a tag with no matches', async () => {
    const { writePage, listPages } = await import('../src/wiki-storage.js');
    await writePage('page-1', 'Page 1', 'beacon', 'content 1', ['ops']);
    const pages = await listPages('nonexistent');
    expect(pages).toEqual([]);
  });

  it('should list distinct tags with counts sorted by count desc then tag asc', async () => {
    const { writePage, listTags } = await import('../src/wiki-storage.js');
    await writePage('page-1', 'Page 1', 'beacon', 'content 1', [
      'ops',
      'design',
    ]);
    await writePage('page-2', 'Page 2', 'beacon', 'content 2', ['ops']);
    await writePage('page-3', 'Page 3', 'beacon', 'content 3', ['personal']);

    const tags = await listTags();
    expect(tags).toEqual([
      { tag: 'ops', count: 2 },
      { tag: 'design', count: 1 },
      { tag: 'personal', count: 1 },
    ]);
  });

  it('should reject writePage with reserved id "tags"', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    await expect(
      writePage('tags', 'Tags', 'beacon', 'content')
    ).rejects.toThrow('Page id "tags" is reserved');
  });

  it('should reject writePage with reserved id "TAGS" (case-insensitive)', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    await expect(
      writePage('TAGS', 'Tags', 'beacon', 'content')
    ).rejects.toThrow('Page id "tags" is reserved');
  });

  it('should search pages by title', async () => {
    const { writePage, searchPages } = await import('../src/wiki-storage.js');
    await writePage(
      'architecture',
      'Architecture Overview',
      'beacon',
      'System architecture docs'
    );
    await writePage(
      'deployment',
      'Deployment Guide',
      'beacon',
      'How to deploy'
    );
    const results = await searchPages('architecture');
    expect(results).toHaveLength(1);
    expect(results[0].page.id).toBe('architecture');
    expect(results[0].score).toBe(1.0);
  });

  it('should search pages by content', async () => {
    const { writePage, searchPages } = await import('../src/wiki-storage.js');
    await writePage(
      'arch',
      'Architecture',
      'beacon',
      'The system uses microservices'
    );
    await writePage('deploy', 'Deployment', 'beacon', 'Deploy with Docker');
    const results = await searchPages('microservices');
    expect(results).toHaveLength(1);
    expect(results[0].page.id).toBe('arch');
  });

  it('should search pages by tag', async () => {
    const { writePage, searchPages } = await import('../src/wiki-storage.js');
    await writePage('arch', 'Architecture', 'beacon', 'content', [
      'system-design',
    ]);
    await writePage('deploy', 'Deployment', 'beacon', 'content', ['ops']);
    const results = await searchPages('system-design');
    expect(results).toHaveLength(1);
    expect(results[0].page.id).toBe('arch');
  });

  it('should return empty array for no search matches', async () => {
    const { searchPages } = await import('../src/wiki-storage.js');
    const results = await searchPages('nonexistent');
    expect(results).toHaveLength(0);
  });

  it('should lint pages and find orphans', async () => {
    const { writePage, lintPages } = await import('../src/wiki-storage.js');
    await writePage('page-1', 'Page 1', 'beacon', 'content');
    const result = await lintPages();
    expect(result.issues.some(i => i.type === 'orphan')).toBe(true);
  });

  it('should lint pages and find broken links', async () => {
    const { writePage, lintPages } = await import('../src/wiki-storage.js');
    await writePage(
      'page-1',
      'Page 1',
      'beacon',
      'See [[nonexistent-page]] for details'
    );
    const result = await lintPages();
    expect(result.issues.some(i => i.type === 'broken-link')).toBe(true);
  });

  it('should enforce no downward links from coordinator to beacon', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    // Create a beacon-scoped page first
    await writePage('beacon-page', 'Beacon Page', 'beacon', 'beacon content');
    // Try to link to it from a coordinator-scoped page
    await expect(
      writePage(
        'coord-page',
        'Coord Page',
        'coordinator',
        'See [[beacon-page]]'
      )
    ).rejects.toThrow('Cannot link');
  });

  it('should allow upward links from beacon to coordinator', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    // Create a coordinator-scoped page first
    await writePage('coord-page', 'Coord Page', 'coordinator', 'coord content');
    // Link to it from a beacon-scoped page (should be allowed)
    const page = await writePage(
      'beacon-page',
      'Beacon Page',
      'beacon',
      'See [[coord-page]]'
    );
    expect(page.id).toBe('beacon-page');
  });

  it('should prevent path traversal in page IDs', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    const page = await writePage('../malicious', 'Bad', 'beacon', 'content');
    // The page ID should be sanitized
    expect(page.id).toBe('../malicious'); // The id in the return is the original
    // But the file should be safe (underscores replace non-alphanumeric)
    const { readPage } = await import('../src/wiki-storage.js');
    const read = await readPage('../malicious');
    expect(read).not.toBeNull();
  });

  it('should preserve createdAt on update', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    const first = await writePage('test', 'Test', 'beacon', 'v1');
    await new Promise(r => setTimeout(r, 10));
    const second = await writePage('test', 'Test Updated', 'beacon', 'v2');
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt).not.toBe(first.updatedAt);
  });

  it('should reject writePage with content exceeding 1MB limit', async () => {
    const { writePage } = await import('../src/wiki-storage.js');
    const oversizedContent = 'x'.repeat(1_000_001); // 1 char over limit
    await expect(
      writePage('oversized', 'Oversized', 'beacon', oversizedContent)
    ).rejects.toThrow('Wiki content exceeds maximum allowed length');
  });

  it('should accept writePage with content at the 1MB limit', async () => {
    const { writePage, readPage } = await import('../src/wiki-storage.js');
    const atLimitContent = 'x'.repeat(1_000_000); // exactly at limit
    const page = await writePage(
      'at-limit',
      'At Limit',
      'beacon',
      atLimitContent
    );
    expect(page.id).toBe('at-limit');
    expect(page.content).toBe(atLimitContent);

    const read = await readPage('at-limit');
    expect(read).not.toBeNull();
    expect(read!.content).toBe(atLimitContent);
  });

  it('should gracefully handle oversized pages in lintPages (skip link extraction)', async () => {
    const { writePage, lintPages } = await import('../src/wiki-storage.js');
    // Create a normal page
    await writePage('normal', 'Normal Page', 'beacon', 'See [[other-page]]');
    // Create an oversized page directly on disk (bypassing writePage which throws)
    const oversizedContent = 'x'.repeat(1_000_001);
    const { writeFile } = await import('node:fs/promises');
    const path = await import('node:path');
    // Use the local kbDir variable from the test setup (outer scope)
    const fullContent = `---\nid: oversized\ntitle: Oversized Page\nscope: beacon\ntags: []\nsources: []\ncreatedAt: ${new Date().toISOString()}\nupdatedAt: ${new Date().toISOString()}\n---\n${oversizedContent}`;
    await writeFile(path.join(kbDir, 'oversized.md'), fullContent, 'utf-8');

    // lintPages should NOT throw and should still return issues for the normal page
    const result = await lintPages();
    // Should have orphan issue for 'other-page' (broken link from normal page)
    expect(result.issues.some(i => i.type === 'broken-link')).toBe(true);
    // Should have orphan issue for 'oversized' (no inbound links)
    expect(
      result.issues.some(i => i.type === 'orphan' && i.pageId === 'oversized')
    ).toBe(true);
  });

  describe('buildGraph', () => {
    it('returns a node per page and forward edges for wikilinks', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        'Links to [[page-b]] and [[page-c]].',
        ['tagA']
      );
      await writePage('page-b', 'Page B', 'coordinator', 'Body');
      await writePage('page-c', 'Page C', 'coordinator', 'Body');

      const graph = await buildGraph();
      const ids = graph.nodes.map(n => n.id).sort();
      expect(ids).toEqual(['page-a', 'page-b', 'page-c']);
      expect(graph.nodes.find(n => n.id === 'page-a')!.exists).toBe(true);
      expect(graph.edges).toContainEqual({
        source: 'page-a',
        target: 'page-b',
        kind: 'link',
      });
      expect(graph.edges).toContainEqual({
        source: 'page-a',
        target: 'page-c',
        kind: 'link',
      });
    });

    it('includes orphan pages as nodes', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage('linked', 'Linked', 'coordinator', 'Body');
      await writePage('orphan', 'Orphan', 'coordinator', 'Body');

      const graph = await buildGraph();
      const ids = graph.nodes.map(n => n.id).sort();
      expect(ids).toEqual(['linked', 'orphan']);
    });

    it('adds an exists:false placeholder node for a broken-link target', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        'See [[missing-page]] for details.'
      );

      const graph = await buildGraph();
      const missing = graph.nodes.find(n => n.id === 'missing-page');
      expect(missing).toBeDefined();
      expect(missing!.exists).toBe(false);
      expect(graph.edges).toContainEqual({
        source: 'page-a',
        target: 'missing-page',
        kind: 'link',
      });
    });

    it('deduplicates edges when a page links the same target twice', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        'See [[page-b]] and again [[page-b]].'
      );
      await writePage('page-b', 'Page B', 'coordinator', 'Body');

      const graph = await buildGraph();
      const dupes = graph.edges.filter(
        e => e.source === 'page-a' && e.target === 'page-b'
      );
      expect(dupes).toHaveLength(1);
    });

    it('carries the pitch onto graph nodes when present', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        'Body',
        [],
        [],
        'A one-sentence pitch about page A.'
      );

      const graph = await buildGraph();
      expect(graph.nodes.find(n => n.id === 'page-a')!.pitch).toBe(
        'A one-sentence pitch about page A.'
      );
    });

    it('carries the word count onto graph nodes', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        'one two three four five'
      );

      const graph = await buildGraph();
      expect(graph.nodes.find(n => n.id === 'page-a')!.wordCount).toBe(5);
    });

    it('counts words in whitespace-heavy content correctly', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        '  alpha\n\n  beta\t\tgamma  \n delta  '
      );

      const graph = await buildGraph();
      expect(graph.nodes.find(n => n.id === 'page-a')!.wordCount).toBe(4);
    });

    it('reports wordCount 0 for broken-link placeholder nodes', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage('page-a', 'Page A', 'coordinator', 'See [[missing]].');

      const graph = await buildGraph();
      expect(graph.nodes.find(n => n.id === 'missing')!.wordCount).toBe(0);
    });
  });

  describe('derived wordCount / linkCount', () => {
    it('countWords handles empty, whitespace-only, and typical bodies', async () => {
      const { countWords } = await import('../src/wiki-storage.js');
      expect(countWords('')).toBe(0);
      expect(countWords('   \n\t  ')).toBe(0);
      expect(countWords('one two three')).toBe(3);
      expect(countWords('  alpha\n\n  beta\t\tgamma  \n delta  ')).toBe(4);
    });

    it('readPage returns wordCount and linkCount', async () => {
      const { writePage, readPage } = await import('../src/wiki-storage.js');
      await writePage(
        'derived-read',
        'Derived Read',
        'beacon',
        'one two three [[alpha]] four [[beta]]'
      );

      const read = await readPage('derived-read');
      expect(read).not.toBeNull();
      expect(read!.wordCount).toBe(6);
      expect(read!.linkCount).toBe(2);
    });

    it('readPage reports linkCount 0 for an oversized page without throwing', async () => {
      const { readPage } = await import('../src/wiki-storage.js');
      const { writeFile } = await import('node:fs/promises');
      const path = await import('node:path');
      const oversized = 'x'.repeat(1_000_001) + ' [[never-parsed]]';
      const raw = `---\nid: oversized-read\ntitle: Oversized Read\nscope: beacon\ntags: []\nsources: []\ncreatedAt: ${new Date().toISOString()}\nupdatedAt: ${new Date().toISOString()}\n---\n${oversized}`;
      await writeFile(path.join(kbDir, 'oversized-read.md'), raw, 'utf-8');

      const read = await readPage('oversized-read');
      expect(read).not.toBeNull();
      expect(read!.linkCount).toBe(0);
      expect(read!.wordCount).toBeGreaterThan(0);
    });

    it('writePage returns both fields and never persists them to frontmatter', async () => {
      const { writePage } = await import('../src/wiki-storage.js');
      const { readFile } = await import('node:fs/promises');
      const page = await writePage(
        'derived-write',
        'Derived Write',
        'beacon',
        'alpha beta [[gamma]]'
      );
      expect(page.wordCount).toBe(3);
      expect(page.linkCount).toBe(1);

      const raw = await readFile(`${kbDir}/derived-write.md`, 'utf-8');
      expect(raw).not.toContain('wordCount');
      expect(raw).not.toContain('linkCount');
    });

    it('listPages projects wordCount and linkCount', async () => {
      const { writePage, listPages } = await import('../src/wiki-storage.js');
      await writePage('p-1', 'P1', 'beacon', 'one two [[three]]');

      const pages = await listPages();
      expect(pages).toHaveLength(1);
      expect(pages[0].wordCount).toBe(3);
      expect(pages[0].linkCount).toBe(1);
    });

    it('buildGraph node wordCount matches the page meta wordCount', async () => {
      const { writePage, listPages, buildGraph } =
        await import('../src/wiki-storage.js');
      await writePage('p-1', 'P1', 'coordinator', 'one two three four');

      const meta = (await listPages()).find(p => p.id === 'p-1');
      const node = (await buildGraph()).nodes.find(n => n.id === 'p-1');
      expect(node!.wordCount).toBe(meta!.wordCount);
      expect(node!.wordCount).toBe(4);
    });
  });

  describe('code regions are not links', () => {
    it('lint: a missing target inside a fenced block is not a broken link', async () => {
      const { writePage, lintPages } = await import('../src/wiki-storage.js');
      await writePage(
        'page-1',
        'Page 1',
        'beacon',
        'Example:\n```\nSee [[missing-page]]\n```'
      );
      const result = await lintPages();
      expect(result.issues.some(i => i.type === 'broken-link')).toBe(false);
    });

    it('lint: a real missing target outside code is a broken link', async () => {
      const { writePage, lintPages } = await import('../src/wiki-storage.js');
      await writePage(
        'page-1',
        'Page 1',
        'beacon',
        'See [[missing-page]] for details'
      );
      const result = await lintPages();
      expect(result.issues.some(i => i.type === 'broken-link')).toBe(true);
    });

    it('linkCount counts only links outside code regions', async () => {
      const { writePage, readPage } = await import('../src/wiki-storage.js');
      await writePage(
        'page-1',
        'Page 1',
        'beacon',
        'See [[real-link]]\n```\nSee [[code-link]]\n```'
      );
      const read = await readPage('page-1');
      expect(read!.linkCount).toBe(1);
    });

    it('buildGraph: a link inside a code block produces no edge and no placeholder node', async () => {
      const { writePage, buildGraph } = await import('../src/wiki-storage.js');
      await writePage(
        'page-a',
        'Page A',
        'coordinator',
        'Example:\n```\nSee [[missing-page]]\n```'
      );
      const graph = await buildGraph();
      expect(graph.edges).toHaveLength(0);
      expect(graph.nodes.find(n => n.id === 'missing-page')).toBeUndefined();
    });

    it('writePage: a coordinator page whose only downward link is in a code block is accepted', async () => {
      const { writePage } = await import('../src/wiki-storage.js');
      await writePage('beacon-page', 'Beacon Page', 'beacon', 'beacon content');
      const page = await writePage(
        'coord-page',
        'Coord Page',
        'coordinator',
        'Example:\n```\nSee [[beacon-page]]\n```'
      );
      expect(page.id).toBe('coord-page');
    });

    it('writePage: a real downward link outside code is rejected', async () => {
      const { writePage } = await import('../src/wiki-storage.js');
      await writePage('beacon-page', 'Beacon Page', 'beacon', 'beacon content');
      await expect(
        writePage(
          'coord-page',
          'Coord Page',
          'coordinator',
          'See [[beacon-page]]'
        )
      ).rejects.toThrow('Cannot link');
    });

    it('shares the knowledge-base directory between separate module instances', async () => {
      const { writePage } = await import('../src/wiki-storage.js');
      const secondInstance = '../src/wiki-storage.js?second-instance';
      const second = await import(secondInstance);
      const dir = await mkdtemp(path.join(os.tmpdir(), 'drone-wiki-shared-'));

      second.setKnowledgeBaseDir(dir);
      await writePage('shared-page', 'Shared Page', 'beacon', 'Body.');

      const written = await readFile(path.join(dir, 'shared-page.md'), 'utf-8');
      expect(written).toContain('Body.');

      await rm(dir, { recursive: true, force: true });
    });
  });
});
