import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyBeaconSignature } from '../src/verification.js';
import { readClientCertCache } from '../src/client-cert.js';

class FakeWebSocket extends EventEmitter {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  static args: Array<[string, unknown]> = [];
  sent: string[] = [];
  readyState = FakeWebSocket.OPEN;

  constructor(url?: string, options?: unknown) {
    super();
    FakeWebSocket.instances.push(this);
    FakeWebSocket.args.push([url ?? '', options]);
  }

  send(data: string, cb?: (err?: Error) => void): void {
    this.sent.push(data);
    cb?.();
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close', 1000, Buffer.from(''));
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent.map(s => JSON.parse(s));
  }
}

// Real CSR minting shells out to openssl (~tens of ms per pass), which
// starves the fake-timer loop of settle time. The enrollment CSR is not
// under test here (client-cert.test.ts covers real minting), so only the
// enrollment path's openssl call (its drone-csr- tmpdir) is canned; every
// other openssl invocation in this file stays real.
const FORGED_CSR = [
  '-----BEGIN CERTIFICATE REQUEST-----',
  'canned-csr-not-parsed-by-anything-under-test',
  '-----END CERTIFICATE REQUEST-----',
  '',
].join('\n');

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const realExecFile = actual.execFile as (
    file: string,
    args: readonly string[],
    ...rest: unknown[]
  ) => unknown;
  const fsp = await import('node:fs/promises');
  const stubbed = (
    file: string,
    args: readonly string[],
    ...rest: unknown[]
  ): unknown => {
    if (
      file === 'openssl' &&
      args.includes('-new') &&
      args.some(a => typeof a === 'string' && a.includes('drone-csr-'))
    ) {
      const outPath = args[args.indexOf('-out') + 1] as string;
      const callback = rest[rest.length - 1] as (err: Error | null) => void;
      void fsp.writeFile(outPath, FORGED_CSR).then(
        () => callback(null),
        err => callback(err as Error)
      );
      return undefined;
    }
    return realExecFile(file, args, ...rest);
  };
  return { ...actual, execFile: stubbed };
});

vi.mock('ws', () => ({ default: FakeWebSocket }));
vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const captured: {
  urls: string[];
  bodies: unknown[];
  headers: Array<Record<string, unknown>>;
  failuresRemaining: number;
  gate: Promise<void> | null;
  fetchArgs: unknown[][];
  issueStatus: number;
  issueCalls: Array<Record<string, unknown>>;
  nextIssueCert: (() => Promise<{ certPem: string; notAfter: number }>) | null;
} = {
  urls: [],
  bodies: [],
  headers: [],
  failuresRemaining: 0,
  gate: null,
  fetchArgs: [],
  issueStatus: 403,
  issueCalls: [],
  nextIssueCert: null,
};

vi.mock('../src/coordinator-fetch.js', () => ({
  createCoordinatorFetch: (...args: unknown[]) => {
    captured.fetchArgs.push(args);
    return async (url: string, init?: RequestInit) => {
      if (captured.gate) await captured.gate;
      captured.urls.push(url);
      if (init?.body) captured.bodies.push(JSON.parse(init.body as string));
      captured.headers.push((init?.headers as Record<string, unknown>) ?? {});
      if (url.includes('/api/beacons/trust/issue')) {
        captured.issueCalls.push(JSON.parse(init?.body as string));
        if (captured.issueStatus !== 200 || !captured.nextIssueCert) {
          return new Response('not approved', {
            status: captured.issueStatus,
          });
        }
        const issued = await captured.nextIssueCert();
        return new Response(JSON.stringify(issued), { status: 200 });
      }
      if (captured.failuresRemaining > 0) {
        captured.failuresRemaining--;
        return new Response('nope', { status: 503 });
      }
      return new Response(JSON.stringify({ hash: 'deadbeef' }), {
        status: 200,
      });
    };
  },
}));

const { createExtensionNode } = await import('../src/extension-server.js');
const { logger } = (await import('../src/logger.js')) as unknown as {
  logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
};

let dataDir: string;

beforeEach(async () => {
  FakeWebSocket.instances = [];
  FakeWebSocket.args = [];
  captured.urls = [];
  captured.bodies = [];
  captured.headers = [];
  captured.failuresRemaining = 0;
  captured.gate = null;
  captured.fetchArgs = [];
  captured.issueStatus = 403;
  captured.issueCalls = [];
  captured.nextIssueCert = null;
  logger.info.mockClear();
  logger.warn.mockClear();
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ext-node-'));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
  vi.useRealTimers();
});

const execFileAsync = promisify(execFile);

function toOpenSSLDate(epochMs: number): string {
  return (
    new Date(epochMs).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  );
}

/** Write a <dir>/node-client-cert.pem cache entry; returns the cert PEM. */
async function forgeCacheEntry(
  dir: string,
  dates: { notBefore: number; notAfter: number }
): Promise<string> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ext-leaf-'));
  const keyPath = path.join(tmpDir, 'k.pem');
  const csrPath = path.join(tmpDir, 'r.pem');
  const leafPath = path.join(tmpDir, 'leaf.pem');
  try {
    await execFileAsync('openssl', [
      'genpkey',
      '-algorithm',
      'ed25519',
      '-out',
      keyPath,
    ]);
    await execFileAsync('openssl', [
      'req',
      '-new',
      '-key',
      keyPath,
      '-subj',
      '/CN=forge',
      '-out',
      csrPath,
    ]);
    await execFileAsync('openssl', [
      'x509',
      '-req',
      '-in',
      csrPath,
      '-signkey',
      keyPath,
      '-not_before',
      toOpenSSLDate(dates.notBefore),
      '-not_after',
      toOpenSSLDate(dates.notAfter),
      '-out',
      leafPath,
    ]);
    const leafPem = await readFile(leafPath, 'utf-8');
    const keyPem = await readFile(keyPath, 'utf-8');
    await writeFile(
      path.join(dir, 'node-client-cert.pem'),
      `${leafPem}\n${keyPem}`,
      { mode: 0o600 }
    );
    return leafPem;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Forge a standalone parseable leaf PEM (openssl self-signed) for mocking
 * coordinator issue responses.
 */
async function forgeLeafPem(
  privateKeyPem: string,
  nodeId: string,
  opts: { notBefore?: number; notAfter?: number } = {}
): Promise<string> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ext-leaf2-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const csrPath = path.join(tmpDir, 'csr.pem');
  const leafPath = path.join(tmpDir, 'leaf.pem');
  try {
    await writeFile(keyPath, privateKeyPem, { mode: 0o600 });
    await execFileAsync('openssl', [
      'req',
      '-new',
      '-key',
      keyPath,
      '-subj',
      `/CN=${nodeId}`,
      '-out',
      csrPath,
    ]);
    const args = ['x509', '-req', '-in', csrPath, '-signkey', keyPath];
    if (opts.notBefore !== undefined) {
      args.push('-not_before', toOpenSSLDate(opts.notBefore));
    }
    if (opts.notAfter !== undefined) {
      args.push('-not_after', toOpenSSLDate(opts.notAfter));
    }
    args.push('-out', leafPath);
    await execFileAsync('openssl', args);
    return await readFile(leafPath, 'utf-8');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

/** Make the mocked coordinator approve the next issue calls. */
function issueOk(notAfter: number): void {
  captured.issueStatus = 200;
  captured.nextIssueCert = async () => {
    const identity = JSON.parse(
      await readFile(path.join(dataDir, 'node-identity.json'), 'utf-8')
    ) as { privateKeyPem: string };
    return {
      certPem: await forgeLeafPem(identity.privateKeyPem, 'node-1', {
        notBefore: Date.now() - 60_000,
        notAfter,
      }),
      notAfter,
    };
  };
}

/** Real setTimeout captured at module load, before any useFakeTimers call. */
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realSleep = (ms: number): Promise<void> =>
  new Promise(resolve => realSetTimeout(resolve, ms));

/**
 * Poll until cond holds. Each turn advances fake timers one second AND
 * yields real event-loop time, so real async work inside timer callbacks
 * (openssl spawns, cache writes) settles between advances. No fixed-tick
 * barriers: the loop exits as soon as cond holds.
 */
async function until(
  cond: () => boolean | Promise<boolean>,
  maxTurns = 600
): Promise<void> {
  for (let turn = 0; turn < maxTurns; turn++) {
    if (await cond()) {
      await vi.advanceTimersByTimeAsync(0);
      await realSleep(2);
      return;
    }
    await vi.advanceTimersByTimeAsync(1000);
    await realSleep(2);
  }
  throw new Error(
    `until timeout after ${maxTurns} turns: urls=${captured.urls.length} ` +
      `issue=${captured.issueCalls.length} warns=${logger.warn.mock.calls
        .map(c => String(c[0]).slice(0, 70))
        .join(' | ')}`
  );
}

const baseOpts = {
  coordinatorUrl: 'http://127.0.0.1:3456',
  id: 'node-1',
  name: 'Test Node',
  capabilities: [
    {
      name: 'echo',
      description: 'Echo',
      paramSchema: { type: 'object' },
    },
  ],
};

describe('createExtensionNode', () => {
  it('registers with the coordinator and sends a manifest on open', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    expect(captured.urls[0]).toBe('http://127.0.0.1:3456/api/beacons');
    expect(captured.bodies[0]).toMatchObject({
      id: 'node-1',
      name: 'Test Node',
      extension: { protocolVersion: 1 },
    });

    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    const manifest = ws.frames().find(f => f.type === 'manifest');
    expect(manifest).toBeDefined();
    expect((manifest!.capabilities as unknown[]).length).toBe(1);

    await node.stop();
  });

  it('dispatches invokeAction to onInvokeAction and replies', async () => {
    const onInvokeAction = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: { echoed: 'hi' },
    });
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      handlers: { onInvokeAction },
    });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'command',
          id: 'req-1',
          command: 'invokeAction',
          payload: { action: 'echo', params: { q: 'hi' }, caller: 'ui' },
        })
      )
    );
    await new Promise(r => setImmediate(r));

    expect(onInvokeAction).toHaveBeenCalledWith(
      'echo',
      { q: 'hi' },
      {
        caller: 'ui',
        sessionId: undefined,
      }
    );
    const reply = ws.frames().find(f => f.type === 'response');
    expect(reply).toMatchObject({
      id: 'req-1',
      ok: true,
      status: 200,
      body: { echoed: 'hi' },
    });
    await node.stop();
  });

  it('dispatches invokeTool to onInvokeTool', async () => {
    const onInvokeTool = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      handlers: { onInvokeTool },
    });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'command',
          id: 'req-2',
          command: 'invokeTool',
          payload: {
            action: 'echo',
            params: { q: 'x' },
            caller: 'agent',
            sessionId: 'sess-1',
          },
        })
      )
    );
    await new Promise(r => setImmediate(r));
    expect(onInvokeTool).toHaveBeenCalledWith(
      'echo',
      { q: 'x' },
      {
        caller: 'agent',
        sessionId: 'sess-1',
      }
    );
    await node.stop();
  });

  it('dispatches session events to handlers', async () => {
    const onSessionStarted = vi.fn();
    const onSessionEnded = vi.fn();
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      handlers: { onSessionStarted, onSessionEnded },
    });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'event',
          event: 'sessionStarted',
          session: { sessionId: 's1' },
        })
      )
    );
    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'event',
          event: 'sessionEnded',
          session: { sessionId: 's1' },
        })
      )
    );
    await new Promise(r => setImmediate(r));
    expect(onSessionStarted).toHaveBeenCalledWith({ sessionId: 's1' });
    expect(onSessionEnded).toHaveBeenCalledWith({ sessionId: 's1' });
    await node.stop();
  });

  it('emits inject / inject-remove frames', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.sent = [];

    node.injectFragment({
      target: 's1',
      id: 'frag-1',
      content: '# Hello',
    });
    node.injectReminder({ target: 's1', id: 'rem-1', content: 'Note' });
    node.injectTools({ target: 's1', capabilities: ['echo'] });
    node.removeInjection({
      target: 's1',
      kind: 'fragment',
      injectionId: 'frag-1',
    });

    const frames = ws.frames();
    expect(frames[0]).toMatchObject({
      type: 'inject',
      id: 'frag-1',
      target: 's1',
      kind: 'fragment',
      content: '# Hello',
      phase: 'header',
    });
    expect(frames[1]).toMatchObject({ type: 'inject', kind: 'reminder' });
    expect(frames[2]).toMatchObject({
      type: 'inject',
      kind: 'tools',
      tools: [{ capability: 'echo' }],
    });
    expect(frames[3]).toMatchObject({
      type: 'inject-remove',
      kind: 'fragment',
      injectionId: 'frag-1',
    });
    await node.stop();
  });

  it('drains the pending tools ack when the coordinator confirms injection', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.sent = [];

    const pending = node.injectTools({ target: 's1', capabilities: ['echo'] });
    const frame = ws
      .frames()
      .find(f => f.type === 'inject' && f.kind === 'tools');
    expect(frame).toBeDefined();

    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'injectResult',
          payload: { id: frame!.id, applied: true },
        })
      )
    );

    await expect(pending).resolves.toEqual({ applied: true });
    await node.stop();
  });

  it('ignores an injectResult whose id was never registered', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');

    for (const id of ['tools:unknown', 'hasOwnProperty', '__proto__']) {
      expect(() =>
        ws.emit(
          'message',
          Buffer.from(
            JSON.stringify({
              type: 'injectResult',
              payload: { id, applied: true },
            })
          )
        )
      ).not.toThrow();
    }
    await new Promise(r => setImmediate(r));
    await node.stop();
  });

  it('uploads a bundle over HTTP', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const result = await node.uploadBundle({
      name: 'panel',
      version: '1.0.0',
      files: [{ name: 'index.js', contentBase64: 'AA==' }],
    });
    expect(result.hash).toBe('deadbeef');
    expect(captured.urls.at(-1)).toContain('/api/extensions/bundles/panel');
    await node.stop();
  });

  it('re-declares the manifest dynamically', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    ws.sent = [];
    node.declareManifest({
      protocolVersion: 1,
      capabilities: [{ name: 'new', description: 'n', paramSchema: {} }],
      bundles: [],
    });
    const manifest = ws.frames().find(f => f.type === 'manifest');
    expect((manifest!.capabilities as Array<{ name: string }>)[0].name).toBe(
      'new'
    );
    await node.stop();
  });

  it('reconnects after a close', async () => {
    vi.useFakeTimers();
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const first = FakeWebSocket.instances[0];
    first.emit('open');
    first.close();
    vi.advanceTimersByTime(2000);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
    await node.stop();
    vi.useRealTimers();
  });

  it('resolves before registration when awaitRegistration is false', async () => {
    let releaseGate: () => void = () => {};
    captured.gate = new Promise<void>(resolve => {
      releaseGate = resolve;
    });

    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      awaitRegistration: false,
    });

    expect(captured.bodies).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);

    releaseGate();
    await new Promise(r => setImmediate(r));

    expect(captured.bodies[0]).toMatchObject({ id: 'node-1' });
    expect(FakeWebSocket.instances).toHaveLength(1);
    await node.stop();
  });

  it('retries registration in the background until it succeeds', async () => {
    vi.useFakeTimers();
    captured.failuresRemaining = 2;

    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      awaitRegistration: false,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(captured.urls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(captured.urls).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(2000);
    expect(captured.urls).toHaveLength(3);
    expect(FakeWebSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60000);
    expect(captured.urls).toHaveLength(3);

    await node.stop();
    vi.useRealTimers();
  });

  it('does not connect when stopped during registration retry', async () => {
    vi.useFakeTimers();
    captured.failuresRemaining = 5;

    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      awaitRegistration: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(captured.urls).toHaveLength(1);

    await node.stop();
    await vi.advanceTimersByTimeAsync(120000);

    expect(captured.urls).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(0);
    vi.useRealTimers();
  });

  it('passes requestTimeoutMs to the coordinator fetch', async () => {
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      requestTimeoutMs: 1234,
    });
    expect(captured.fetchArgs[0][3]).toBe(1234);
    await node.stop();
  });

  it('sends its own address and no port in the registration payload', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    expect(captured.bodies[0]).toMatchObject({ host: '127.0.0.1' });
    expect(captured.bodies[0]).not.toHaveProperty('port');
    await node.stop();
  });

  it('honors an explicit host in the registration payload', async () => {
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      host: '10.0.0.9',
    });
    expect(captured.bodies[0]).toMatchObject({ host: '10.0.0.9' });
    await node.stop();
  });

  it('targets the socket with a claimed id and no client cert over http', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const [url, options] = FakeWebSocket.args[0];
    expect(url).toBe('ws://127.0.0.1:3456/ws/beacon?beaconId=node-1');
    expect(options).toMatchObject({ headers: { 'x-node-id': 'node-1' } });
    expect(options).not.toHaveProperty('cert');
    expect(options).not.toHaveProperty('key');
    await node.stop();
  });

  it('targets the socket with a client cert and no query over https', async () => {
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      coordinatorUrl: 'https://127.0.0.1:3456',
    });
    const [url, options] = FakeWebSocket.args[0];
    expect(url).toBe('wss://127.0.0.1:3456/ws/beacon');
    expect(options).not.toHaveProperty('rejectUnauthorized');
    expect(
      (options as Record<string, unknown>).checkServerIdentity
    ).toBeInstanceOf(Function);
    expect(options).toHaveProperty('cert');
    expect(options).toHaveProperty('key');
    await node.stop();
  });

  it('presents a fresh CA client cert from the cache over https', async () => {
    const certPem = await forgeCacheEntry(dataDir, {
      notBefore: Date.now() - 60_000,
      notAfter: Date.now() + 3_600_000,
    });
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      coordinatorUrl: 'https://127.0.0.1:3456',
    });
    const [, options] = FakeWebSocket.args[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options.cert).toBe(certPem);
    await node.stop();
  });

  it('falls back to the RSA identity when the cached client cert is expired', async () => {
    const expiredPem = await forgeCacheEntry(dataDir, {
      notBefore: Date.now() - 3_600_000,
      notAfter: Date.now() - 60_000,
    });
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      coordinatorUrl: 'https://127.0.0.1:3456',
    });
    const [, options] = FakeWebSocket.args[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(options.cert).not.toBe(expiredPem);
    expect(options.cert).toContain('BEGIN CERTIFICATE');
    expect(options.key).toBeTruthy();
    await node.stop();
  });

  it('claims its node id on a bundle upload over http', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    await node.uploadBundle({
      name: 'panel',
      version: '1.0.0',
      files: [{ name: 'index.js', contentBase64: 'AA==' }],
    });
    const uploadHeaders = captured.headers.at(-1) as Record<string, unknown>;
    expect(uploadHeaders['x-node-id']).toBe('node-1');
    await node.stop();
  });

  it('does not claim a node id on a bundle upload over https', async () => {
    const node = await createExtensionNode({
      ...baseOpts,
      dataDir,
      coordinatorUrl: 'https://127.0.0.1:3456',
    });
    await node.uploadBundle({
      name: 'panel',
      version: '1.0.0',
      files: [{ name: 'index.js', contentBase64: 'AA==' }],
    });
    const uploadHeaders = captured.headers.at(-1) as Record<string, unknown>;
    expect(uploadHeaders['x-node-id']).toBeUndefined();
    await node.stop();
  });

  it('does not log success before admission, and logs once on admission', async () => {
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const ws = FakeWebSocket.instances[0];
    ws.emit('open');
    expect(
      logger.info.mock.calls.some(c => String(c[0]).includes('connected to'))
    ).toBe(false);
    expect(
      logger.info.mock.calls.some(c =>
        String(c[0]).includes('awaiting admission')
      )
    ).toBe(true);

    ws.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'event',
          event: 'sessionStarted',
          session: { sessionId: 's1' },
        })
      )
    );
    expect(
      logger.info.mock.calls.some(c => String(c[0]).includes('admitted'))
    ).toBe(true);
    await node.stop();
  });

  it('logs one warning and escalates the backoff when never admitted (4002)', async () => {
    vi.useFakeTimers();
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    const first = FakeWebSocket.instances[0];
    first.emit('open');
    first.emit('close', 4002, Buffer.from('not approved'));

    const warnings = logger.warn.mock.calls.filter(c =>
      String(c[0]).includes('not admitted')
    );
    expect(warnings).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    const second = FakeWebSocket.instances[1];
    second.emit('open');
    second.emit('close', 4002, Buffer.from('not approved'));
    // Still exactly one warning: the log is not repeated per attempt.
    expect(
      logger.warn.mock.calls.filter(c => String(c[0]).includes('not admitted'))
    ).toHaveLength(1);

    await node.stop();
    vi.useRealTimers();
  });

  it('boots and opens the socket when registration fails with default options', async () => {
    vi.useFakeTimers();
    captured.failuresRemaining = 1;
    const node = await createExtensionNode({ ...baseOpts, dataDir });
    expect(FakeWebSocket.instances).toHaveLength(1);
    await node.stop();
    vi.useRealTimers();
  });

  describe('client-cert renewal loop (ADR 317 follow-up)', () => {
    async function startHttpsNode() {
      return createExtensionNode({
        ...baseOpts,
        dataDir,
        coordinatorUrl: 'https://127.0.0.1:3456',
      });
    }

    it('sends a correctly signed issue payload through the pinned fetch', async () => {
      vi.useFakeTimers();
      issueOk(Date.now() + 3_600_000);
      const node = await startHttpsNode();
      await until(() => captured.issueCalls.length >= 1);
      const body = captured.issueCalls[0];
      expect(body.nodeId).toBe('node-1');
      expect(Math.abs((body.timestamp as number) - Date.now())).toBeLessThan(
        300_000
      );
      expect(String(body.csrPem)).toContain(
        '-----BEGIN CERTIFICATE REQUEST-----'
      );
      const identity = JSON.parse(
        await readFile(path.join(dataDir, 'node-identity.json'), 'utf-8')
      ) as { publicKey: string };
      expect(
        verifyBeaconSignature(
          identity.publicKey,
          `${body.nodeId}:${body.timestamp}:${body.csrPem}`,
          String(body.sig)
        )
      ).toBe(true);
      await node.stop();
      vi.useRealTimers();
    });

    it('presents the renewed cert on the next socket after a successful pass', async () => {
      vi.useFakeTimers();
      // A stale-but-valid cache: the renewal pass must replace it.
      const oldPem = await forgeCacheEntry(dataDir, {
        notBefore: Date.now() - 18 * 3_600_000,
        notAfter: Date.now() + 6 * 3_600_000,
      });
      issueOk(Date.now() + 6 * 3_600_000);
      const node = await startHttpsNode();
      const firstOptions = FakeWebSocket.args[0][1] as Record<string, unknown>;
      expect(firstOptions.cert).toBe(oldPem);
      await until(() => captured.issueCalls.length >= 1);
      // The holder mutation lands only after the real openssl+cache work
      // inside the pass settles; wait for the cache to hold the new cert
      // before cycling the socket.
      await until(async () => {
        const cached = await readClientCertCache(dataDir);
        return cached !== undefined && cached.certPem !== firstOptions.cert;
      });
      FakeWebSocket.instances[0].emit('close', 1000, Buffer.from(''));
      await vi.advanceTimersByTimeAsync(1000);
      const nextOptions = FakeWebSocket.args.at(-1)![1] as Record<
        string,
        unknown
      >;
      expect(nextOptions.cert).not.toBe(firstOptions.cert);
      expect(String(nextOptions.cert)).toContain('BEGIN CERTIFICATE');
      await node.stop();
      vi.useRealTimers();
    });

    it('keeps presenting the old cert when issuance fails (fail-soft)', async () => {
      vi.useFakeTimers();
      const node = await startHttpsNode();
      const firstOptions = FakeWebSocket.args[0][1] as Record<string, unknown>;
      await until(() => captured.issueCalls.length >= 1);
      FakeWebSocket.instances[0].emit('close', 1000, Buffer.from(''));
      await vi.advanceTimersByTimeAsync(1000);
      const nextOptions = FakeWebSocket.args.at(-1)![1] as Record<
        string,
        unknown
      >;
      expect(nextOptions.cert).toBe(firstOptions.cert);
      await node.stop();
      vi.useRealTimers();
    });

    it('enrolls a legacy install (no cache) on the timer without restart', async () => {
      vi.useFakeTimers();
      issueOk(Date.now() + 3_600_000);
      const node = await startHttpsNode();
      const firstOptions = FakeWebSocket.args[0][1] as Record<string, unknown>;
      await until(() => captured.issueCalls.length >= 1);
      await until(async () => {
        const cached = await readClientCertCache(dataDir);
        return cached !== undefined && cached.certPem !== firstOptions.cert;
      });
      FakeWebSocket.instances[0].emit('close', 1000, Buffer.from(''));
      await vi.advanceTimersByTimeAsync(1000);
      const nextOptions = FakeWebSocket.args.at(-1)![1] as Record<
        string,
        unknown
      >;
      expect(nextOptions.cert).not.toBe(firstOptions.cert);
      await node.stop();
      vi.useRealTimers();
    });

    it('retries about every 60 s while unenrolled', async () => {
      vi.useFakeTimers();
      const node = await startHttpsNode();
      await until(() => captured.issueCalls.length >= 1);
      const atFirst = captured.issueCalls.length;
      // Pass 1 lands at the 60 s initial delay (~turn 60); pass 2 at ~turn 120.
      await until(() => captured.issueCalls.length > atFirst, 150);
      await node.stop();
      vi.useRealTimers();
    });

    it('does not re-issue while the cached cert is fresh (holding cadence)', async () => {
      vi.useFakeTimers();
      issueOk(Date.now() + 3_600_000);
      const node = await startHttpsNode();
      await until(() => captured.issueCalls.length >= 1);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(captured.issueCalls).toHaveLength(1);
      await node.stop();
      vi.useRealTimers();
    });
    // The min(span/4, 1h) renewal-delay math is covered directly against the
    // shared module by drone-beacon/test/client-cert-enrollment.test.ts.

    it('stop() stops the renewal passes', async () => {
      vi.useFakeTimers();
      const node = await startHttpsNode();
      await until(() => captured.issueCalls.length >= 1);
      await node.stop();
      const atStop = captured.issueCalls.length;
      // Advance well past two retry periods while yielding real time per
      // turn: a not-stopped loop would fire passes at +60 s and +120 s and
      // complete their real async work, growing issueCalls.
      for (let i = 0; i < 200; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        await realSleep(2);
      }
      expect(captured.issueCalls).toHaveLength(atStop);
      vi.useRealTimers();
    });

    it('warns once per failure streak, then quiet; success resets the guard', async () => {
      vi.useFakeTimers();
      const node = await startHttpsNode();
      await until(() => captured.issueCalls.length >= 3, 200);
      const warnCount = () =>
        logger.warn.mock.calls.filter(c => String(c[0]).includes('Client-cert'))
          .length;
      expect(warnCount()).toBe(1);
      // A success resets the streak: approve with an immediately stale cert,
      // then refuse again — the reissue failure must warn a second time.
      issueOk(Date.now() + 10_000);
      // Passes land ~60 fake seconds apart (60 s initial delay, then 60 s
      // retries): phase 2 success ~turn 240, phase 3 failure ~turn 300.
      await until(() => captured.issueCalls.length >= 4, 260);
      captured.issueStatus = 403;
      captured.nextIssueCert = null;
      await until(() => captured.issueCalls.length >= 5, 350);
      expect(warnCount()).toBe(2);
      await node.stop();
      vi.useRealTimers();
    });
  });
});
