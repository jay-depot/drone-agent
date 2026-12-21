import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  localNodeKeyMatches,
  setLocalNodeDirs,
  getLocalNodeDirs,
} from '../src/local-node.js';
import { DEFAULT_LOCAL_NODE_DIRS } from 'drone-swarm-common';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'local-node-'));
  setLocalNodeDirs([dir]);
});

afterEach(async () => {
  setLocalNodeDirs([...DEFAULT_LOCAL_NODE_DIRS]);
  await rm(dir, { recursive: true, force: true });
});

describe('local-node', () => {
  it('defaults to DEFAULT_LOCAL_NODE_DIRS', () => {
    setLocalNodeDirs([...DEFAULT_LOCAL_NODE_DIRS]);
    expect(getLocalNodeDirs()).toEqual([...DEFAULT_LOCAL_NODE_DIRS]);
  });

  it('matches a public key in a beacon identity file', async () => {
    await writeFile(
      path.join(dir, 'beacon-identity.json'),
      JSON.stringify({ id: 'b1', publicKey: 'KEY-A' })
    );
    expect(await localNodeKeyMatches('KEY-A')).toBe(true);
  });

  it('matches a public key in a node identity file', async () => {
    await writeFile(
      path.join(dir, 'node-identity.json'),
      JSON.stringify({ id: 'n1', publicKey: 'KEY-B' })
    );
    expect(await localNodeKeyMatches('KEY-B')).toBe(true);
  });

  it('returns false for a non-matching key', async () => {
    await writeFile(
      path.join(dir, 'beacon-identity.json'),
      JSON.stringify({ id: 'b1', publicKey: 'KEY-A' })
    );
    expect(await localNodeKeyMatches('KEY-OTHER')).toBe(false);
  });

  it('returns false when no identity file exists', async () => {
    expect(await localNodeKeyMatches('KEY-A')).toBe(false);
  });

  it('returns false for an empty public key', async () => {
    expect(await localNodeKeyMatches('')).toBe(false);
  });

  it('skips a directory that does not exist', async () => {
    const missing = path.join(dir, 'nope');
    setLocalNodeDirs([missing, dir]);
    await writeFile(
      path.join(dir, 'beacon-identity.json'),
      JSON.stringify({ publicKey: 'KEY-C' })
    );
    expect(await localNodeKeyMatches('KEY-C')).toBe(true);
  });

  it('expands a ~/ dir against the home directory', async () => {
    await mkdir(path.join(dir, 'sub'), { recursive: true });
    setLocalNodeDirs(['~/nonexistent-drone-test-dir']);
    expect(await localNodeKeyMatches('KEY-A')).toBe(false);
  });

  it('ignores a malformed identity file', async () => {
    await writeFile(path.join(dir, 'beacon-identity.json'), 'not json');
    expect(await localNodeKeyMatches('KEY-A')).toBe(false);
  });
});
