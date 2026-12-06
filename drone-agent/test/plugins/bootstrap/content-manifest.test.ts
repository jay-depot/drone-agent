/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTENT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../src/plugins/bootstrap/content'
);

const ALLOWED_KINDS = ['reference', 'playbook', 'template'];

type ManifestItem = {
  id: string;
  kind: string;
  title: string;
  description: string;
  file: string;
};

describe('bootstrap content manifest', () => {
  it('parses and holds 17 well-formed items', async () => {
    const raw = await readFile(
      path.join(CONTENT_DIR, 'manifest.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw) as { items?: ManifestItem[] };
    expect(Array.isArray(parsed.items)).toBe(true);
    expect(parsed.items).toHaveLength(17);
    for (const item of parsed.items ?? []) {
      expect(typeof item.id).toBe('string');
      expect(item.id.length).toBeGreaterThan(0);
      expect(ALLOWED_KINDS).toContain(item.kind);
      expect(typeof item.title).toBe('string');
      expect(item.title.length).toBeGreaterThan(0);
      expect(typeof item.description).toBe('string');
      expect(item.description.length).toBeGreaterThan(0);
      expect(item.file.length).toBeGreaterThan(0);
    }
  });

  it('has a unique id for every item', async () => {
    const raw = await readFile(
      path.join(CONTENT_DIR, 'manifest.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw) as { items: ManifestItem[] };
    const ids = parsed.items.map(i => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('references a file that exists for every item', async () => {
    const raw = await readFile(
      path.join(CONTENT_DIR, 'manifest.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw) as { items: ManifestItem[] };
    for (const item of parsed.items) {
      await expect(
        access(path.join(CONTENT_DIR, item.file))
      ).resolves.toBeUndefined();
    }
  });
});
