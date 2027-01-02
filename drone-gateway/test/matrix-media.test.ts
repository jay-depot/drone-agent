import { describe, expect, it } from 'vitest';
import {
  OrderedEmitter,
  MediaFetchError,
  MediaTooLargeError,
  appendNotice,
  attachmentMarker,
  classifyAttachment,
  downloadFailureNotice,
  encryptedNotice,
  fetchImageBytes,
  formatBytes,
  tooLargeNotice,
  type MediaFetch,
  type MediaResponse,
} from '../src/adapters/matrix-media.js';

function makeResponse(
  body: Uint8Array,
  headers: Record<string, string> = {}
): MediaResponse {
  return {
    ok: true,
    status: 200,
    headers: { get: name => headers[name.toLowerCase()] ?? null },
    arrayBuffer: async () => {
      const copy = new ArrayBuffer(body.byteLength);
      new Uint8Array(copy).set(body);
      return copy;
    },
  };
}

describe('classifyAttachment', () => {
  it('returns image for m.image regardless of declared MIME', () => {
    const result = classifyAttachment({
      msgtype: 'm.image',
      url: 'mxc://server/abc',
      info: { mimetype: 'image/png', size: 1234 },
    });
    expect(result).toEqual({
      kind: 'image',
      mimeType: 'image/png',
      mxcUrl: 'mxc://server/abc',
      size: 1234,
    });
  });

  it('returns image for m.file with an image MIME type', () => {
    const result = classifyAttachment({
      msgtype: 'm.file',
      url: 'mxc://server/def',
      body: 'photo.jpg',
      info: { mimetype: 'image/jpeg', size: 99 },
    });
    expect(result).toEqual({
      kind: 'image',
      mimeType: 'image/jpeg',
      mxcUrl: 'mxc://server/def',
      size: 99,
    });
  });

  it('falls back to the filename extension for m.file with no declared MIME', () => {
    const result = classifyAttachment({
      msgtype: 'm.file',
      url: 'mxc://server/ghi',
      body: 'img.png',
    });
    expect(result).toEqual({
      kind: 'image',
      mimeType: 'image/png',
      mxcUrl: 'mxc://server/ghi',
      size: undefined,
    });
  });

  it('returns other for m.file with a non-image MIME type', () => {
    const result = classifyAttachment({
      msgtype: 'm.file',
      url: 'mxc://server/x',
      body: 'doc.pdf',
      info: { mimetype: 'application/pdf' },
    });
    expect(result.kind).toBe('other');
  });

  it('returns other for a non-image m.file even with an image-like name mismatch', () => {
    const result = classifyAttachment({
      msgtype: 'm.file',
      url: 'mxc://server/x',
      body: 'notes.txt',
    });
    expect(result.kind).toBe('other');
  });

  it('returns encrypted for content.file with no url', () => {
    const result = classifyAttachment({
      msgtype: 'm.image',
      file: { url: 'mxc://server/enc', key: 'k' },
    });
    expect(result.kind).toBe('encrypted');
  });

  it('returns other for a plain text message', () => {
    expect(classifyAttachment({ msgtype: 'm.text', body: 'hi' }).kind).toBe(
      'other'
    );
  });

  it('returns other for an m.image with no url and no file', () => {
    expect(classifyAttachment({ msgtype: 'm.image', body: 'x' }).kind).toBe(
      'other'
    );
  });
});

describe('formatBytes', () => {
  it('formats sub-kilobyte sizes as bytes', () => {
    expect(formatBytes(512)).toBe('512 B');
  });

  it('formats kilobytes and megabytes with one decimal', () => {
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(20 * 1024 * 1024)).toBe('20.0 MB');
  });
});

describe('notice builders', () => {
  it('names the encrypted limitation', () => {
    expect(encryptedNotice()).toContain('encrypted');
  });

  it('reports the declared size and cap when oversize', () => {
    expect(tooLargeNotice(30, 20)).toBe(
      '[image omitted: 30 B exceeds the 20 B limit]'
    );
  });

  it('reports a generic oversize notice when size is unknown', () => {
    expect(tooLargeNotice(undefined, 20)).toBe(
      '[image omitted: exceeds the 20 B limit]'
    );
  });

  it('reports the download failure reason', () => {
    expect(downloadFailureNotice('HTTP 404')).toBe(
      '[image omitted: download failed (HTTP 404)]'
    );
  });

  it('builds an attachment marker with the MIME type and size', () => {
    expect(attachmentMarker(1, 'image/png', 2048)).toBe(
      '[image #1: image/png, 2.0 KB]'
    );
  });
});

describe('appendNotice', () => {
  it('returns the notice alone when the text is empty', () => {
    expect(appendNotice('', 'notice')).toBe('notice');
  });

  it('joins text and notice on separate lines', () => {
    expect(appendNotice('caption', 'notice')).toBe('caption\nnotice');
  });
});

describe('fetchImageBytes', () => {
  it('returns base64 data and the decoded byte length', async () => {
    const fetchImpl: MediaFetch = async () =>
      makeResponse(new Uint8Array([1, 2, 3, 4]));
    const result = await fetchImageBytes(fetchImpl, 'mxc://x/y', 100);
    expect(result.bytes).toBe(4);
    expect(Buffer.from(result.data, 'base64')).toEqual(
      Buffer.from([1, 2, 3, 4])
    );
  });

  it('rejects before reading the body when content-length exceeds the cap', async () => {
    let readBody = false;
    const fetchImpl: MediaFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => '999' },
      arrayBuffer: async () => {
        readBody = true;
        return new ArrayBuffer(999);
      },
    });
    await expect(
      fetchImageBytes(fetchImpl, 'mxc://x/y', 100)
    ).rejects.toBeInstanceOf(MediaTooLargeError);
    expect(readBody).toBe(false);
  });

  it('rejects when the actual body exceeds the cap despite no header', async () => {
    const fetchImpl: MediaFetch = async () => makeResponse(new Uint8Array(200));
    await expect(
      fetchImageBytes(fetchImpl, 'mxc://x/y', 100)
    ).rejects.toBeInstanceOf(MediaTooLargeError);
  });

  it('wraps a non-OK response as a fetch error', async () => {
    const fetchImpl: MediaFetch = async () => ({
      ok: false,
      status: 404,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    await expect(
      fetchImageBytes(fetchImpl, 'mxc://x/y', 100)
    ).rejects.toBeInstanceOf(MediaFetchError);
  });

  it('a zero cap disables the size check', async () => {
    const fetchImpl: MediaFetch = async () =>
      makeResponse(new Uint8Array(5000));
    const result = await fetchImageBytes(fetchImpl, 'mxc://x/y', 0);
    expect(result.bytes).toBe(5000);
  });
});

describe('OrderedEmitter', () => {
  it('emits in submission order even when a later job finishes first', async () => {
    const emitted: string[] = [];
    const emitter = new OrderedEmitter<string>(v => emitted.push(v));

    let releaseFirst: (() => void) | null = null;
    const first = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });

    emitter.push('c1', async () => {
      await first;
      return 'first';
    });
    emitter.push('c1', async () => 'second');

    // Let the second job's microtasks settle; it must NOT jump ahead.
    await new Promise(resolve => setImmediate(resolve));
    expect(emitted).toEqual([]);

    releaseFirst!();
    await new Promise(resolve => setImmediate(resolve));
    expect(emitted).toEqual(['first', 'second']);
  });

  it('serializes per key, so two keys do not block each other', async () => {
    const emitted: string[] = [];
    const emitter = new OrderedEmitter<string>(v => emitted.push(v));
    emitter.push('a', async () => 'a1');
    emitter.push('b', async () => 'b1');
    await new Promise(resolve => setImmediate(resolve));
    expect(emitted.sort()).toEqual(['a1', 'b1']);
  });

  it('keeps draining after a job throws', async () => {
    const emitted: string[] = [];
    const emitter = new OrderedEmitter<string>(v => emitted.push(v));
    emitter.push('c1', async () => {
      throw new Error('boom');
    });
    emitter.push('c1', async () => 'ok');
    await new Promise(resolve => setImmediate(resolve));
    expect(emitted).toEqual(['ok']);
  });
});
