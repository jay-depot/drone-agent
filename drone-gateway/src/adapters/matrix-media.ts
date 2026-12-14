import { Buffer } from 'node:buffer';
import { imageMimeForPath } from 'drone-core';

/**
 * Minimal structural view of a Matrix `m.room.message` content object. The
 * adapter reads these fields off the SDK's untyped `getContent()` result, so
 * every field is `unknown` until it is validated here.
 */
export interface MatrixContentLike {
  msgtype?: unknown;
  body?: unknown;
  url?: unknown;
  file?: unknown;
  info?: unknown;
}

export type AttachmentKind = 'image' | 'encrypted' | 'other';

export type AttachmentClassification =
  | {
      kind: 'image';
      /** MIME type to stamp on the `DroneImageContent`. */
      mimeType: string;
      /** The `mxc://` URL to download. */
      mxcUrl: string;
      /** The declared size in bytes, when the sender supplied one. */
      size?: number;
    }
  | { kind: 'encrypted' }
  | { kind: 'other' };

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function declaredMimetype(info: unknown): string | undefined {
  if (typeof info !== 'object' || info === null) return undefined;
  const mt = (info as { mimetype?: unknown }).mimetype;
  return typeof mt === 'string' && mt !== '' ? mt : undefined;
}

function declaredSize(info: unknown): number | undefined {
  if (typeof info !== 'object' || info === null) return undefined;
  const size = (info as { size?: unknown }).size;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0
    ? size
    : undefined;
}

/**
 * Classify a Matrix message content object into an attachable image, an
 * unreadable E2EE attachment, or neither.
 *
 * - `m.image` is always an image (the plan's D4). Its MIME type is the declared
 *   `info.mimetype` when that is an `image/*` type, else the filename
 *   extension, else a safe `image/jpeg` default.
 * - `m.file` is an image only when its type says so: the declared
 *   `info.mimetype` wins when present, and the filename extension is consulted
 *   only when the sender declared no type.
 * - Anything with a `content.file` and no `content.url` is E2EE media: the
 *   bytes are encrypted, cannot be read, and must be surfaced as a notice
 *   rather than dropped in silence (the plan's D5).
 * - Everything else is `other` and stays text (the plan's D6).
 */
export function classifyAttachment(
  content: MatrixContentLike
): AttachmentClassification {
  const url = readString(content.url);
  const hasEncryptedFile =
    typeof content.file === 'object' && content.file !== null;

  if (!url && hasEncryptedFile) {
    return { kind: 'encrypted' };
  }

  const msgtype = readString(content.msgtype);
  const declared = declaredMimetype(content.info);
  const filename = readString(content.body);
  const filenameMime = filename ? imageMimeForPath(filename) : undefined;
  const size = declaredSize(content.info);

  if (msgtype === 'm.image') {
    if (!url) return { kind: 'other' };
    const mimeType =
      declared?.startsWith('image/')
        ? declared
        : (filenameMime ?? 'image/jpeg');
    return { kind: 'image', mimeType, mxcUrl: url, size };
  }

  if (msgtype === 'm.file') {
    const mimeType = declared ? declared : filenameMime;
    if (!url || !mimeType?.startsWith('image/')) return { kind: 'other' };
    return { kind: 'image', mimeType, mxcUrl: url, size };
  }

  return { kind: 'other' };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** Text marker appended to a turn for each image carried with it. */
export const attachmentMarker = (
  index: number,
  mimeType: string,
  size: number
): string => `[image #${index}: ${mimeType}, ${formatBytes(size)}]`;

export const encryptedNotice = (): string =>
  '[attachment omitted: encrypted (E2EE) media is not supported yet]';

export const tooLargeNotice = (
  size: number | undefined,
  maxBytes: number
): string =>
  size === undefined
    ? `[image omitted: exceeds the ${formatBytes(maxBytes)} limit]`
    : `[image omitted: ${formatBytes(size)} exceeds the ${formatBytes(maxBytes)} limit]`;

export const downloadFailureNotice = (reason: string): string =>
  `[image omitted: download failed (${reason})]`;

/** Append a notice to turn text, keeping the two on separate lines. */
export const appendNotice = (text: string, notice: string): string =>
  text === '' ? notice : `${text}\n${notice}`;

/** Structural view of a fetch response, so tests can inject a fake. */
export interface MediaResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type MediaFetch = (url: string) => Promise<MediaResponse>;

export class MediaTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(`media is ${bytes} bytes`);
    this.name = 'MediaTooLargeError';
  }
}

export class MediaFetchError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'MediaFetchError';
  }
}

/**
 * Fetch an attachment's bytes and return them base64-encoded alongside their
 * decoded size. `maxBytes` is a second line of defence behind the caller's
 * declared-size pre-check: the `content-length` header is inspected before the
 * body is read, and the actual byte length is checked after. A non-positive
 * `maxBytes` disables the cap.
 */
export async function fetchImageBytes(
  fetchImpl: MediaFetch,
  url: string,
  maxBytes: number
): Promise<{ data: string; bytes: number }> {
  let response: MediaResponse;
  try {
    response = await fetchImpl(url);
  } catch (err) {
    throw new MediaFetchError(err instanceof Error ? err.message : String(err));
  }
  if (!response.ok) {
    throw new MediaFetchError(`HTTP ${response.status}`);
  }
  const rawLength = response.headers.get('content-length');
  const declaredLength = rawLength === null ? undefined : Number(rawLength);
  if (
    maxBytes > 0 &&
    declaredLength !== undefined &&
    Number.isFinite(declaredLength) &&
    declaredLength > maxBytes
  ) {
    throw new MediaTooLargeError(declaredLength);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (maxBytes > 0 && buffer.byteLength > maxBytes) {
    throw new MediaTooLargeError(buffer.byteLength);
  }
  return { data: buffer.toString('base64'), bytes: buffer.byteLength };
}

/**
 * Serializes asynchronous work per key so results emit in the order they were
 * submitted, not the order they complete. The Matrix adapter submits one job
 * per inbound event keyed by conversation; an image download that finishes
 * ahead of an earlier one still waits its turn, so a conversation's turns
 * arrive in the order the user sent them.
 */
export class OrderedEmitter<T> {
  private readonly tails = new Map<string, Promise<void>>();

  constructor(private readonly emit: (value: T) => void) {}

  push(key: string, work: () => Promise<T>): void {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        this.emit(await work());
      })
      .catch(() => {
        // A failed job is contained: the queue must keep draining.
      });
    this.tails.set(key, next);
    void next.finally(() => {
      if (this.tails.get(key) === next) this.tails.delete(key);
    });
  }
}
