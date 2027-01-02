import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mockRedeem = vi.fn();
vi.mock('drone-swarm-common', async importActual => {
  const actual = await importActual<typeof import('drone-swarm-common')>();
  return { ...actual, redeemPreApprovalToken: mockRedeem };
});

vi.mock('drone-core', async importActual => {
  const actual = await importActual<typeof import('drone-core')>();
  return {
    ...actual,
    resolveDroneExecutable: vi.fn(async () => '/usr/bin/drone-agent'),
  };
});

vi.mock('drone-swarm-common/tls', async importActual => {
  const actual = await importActual<typeof import('drone-swarm-common/tls')>();
  return {
    ...actual,
    loadOrCreateTlsIdentity: vi.fn(async () => ({
      certPath: '/tmp/cert.pem',
      keyPath: '/tmp/key.pem',
      fingerprint: 'test-fingerprint',
      certPem: 'CERT',
      keyPem: 'KEY',
    })),
    getTlsOptions: vi.fn(() => ({})),
    setTlsLogger: vi.fn(),
  };
});

vi.mock('drone-swarm-common/wiki-storage', async importActual => {
  const actual =
    await importActual<typeof import('drone-swarm-common/wiki-storage')>();
  return { ...actual, setKnowledgeBaseDir: vi.fn() };
});

const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};
vi.mock('../src/logger.js', () => ({ logger: mockLogger }));

const mockListen = vi.fn(async () => {});
const mockApp = {
  register: vi.fn(async () => {}),
  listen: mockListen,
  close: vi.fn(async () => {}),
};
const mockFastify = vi.fn(() => mockApp);
vi.mock('fastify', () => ({ default: mockFastify }));
vi.mock('@fastify/websocket', () => ({}));

vi.mock('../src/embedding-init.js', () => ({
  initEmbedding: vi.fn(async () => null),
  resolveEmbeddingSpec: vi.fn(() => ({ id: 'test', dimensions: 768 })),
}));

vi.mock('../src/search-indexer.js', () => ({
  SearchIndexer: vi.fn().mockImplementation(function () {
    return { startPeriodicSweep: vi.fn(), stopPeriodicSweep: vi.fn() };
  }),
}));

vi.mock('../src/wiki-indexer.js', () => ({
  WikiIndexer: vi.fn().mockImplementation(function () {
    return { startPeriodicSweep: vi.fn(), stopPeriodicSweep: vi.fn() };
  }),
}));

vi.mock('../src/wiki-index-support.js', () => ({
  runWikiIndexCycle: vi.fn(),
  setWikiIndexer: vi.fn(),
  setWikiReindexDebounceMs: vi.fn(),
}));

vi.mock('../src/db/index.js', () => ({
  initDatabase: vi.fn(),
  closeDatabase: vi.fn(),
  cleanupExpiredMemories: vi.fn(),
  backfillVecChunks: vi.fn(() => 0),
  backfillBqVecChunks: vi.fn(() => 0),
  backfillPersonaMetadata: vi.fn(() => 0),
}));

vi.mock('../src/routes/index.js', () => ({
  registerRoutes: vi.fn(async () => {}),
  setCoordinatorClient: vi.fn(),
  setBeaconAddress: vi.fn(),
  setBeaconUseHttps: vi.fn(),
  setBeaconInfo: vi.fn(),
  triggerCoordinatorSync: vi.fn(async () => {}),
  setSearchIndexer: vi.fn(),
  setRankingConfig: vi.fn(),
}));

vi.mock('../src/coordinator-client.js', () => ({
  createCoordinatorClient: vi.fn(() => ({
    getBaseUrl: () => 'http://127.0.0.1:3456',
    getFetch: () => fetch,
    registerBeacon: vi.fn(),
    pollForApproval: vi.fn(),
    issueClientCert: vi.fn(),
  })),
  setOutboxEnabled: vi.fn(),
}));

vi.mock('../src/outbox-flusher.js', () => ({
  createOutboxFlusher: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));

vi.mock('../src/coordinator-trust.js', () => ({
  initCoordinatorTrust: vi.fn(async () => {}),
  getCoordinatorCertPem: vi.fn(() => undefined),
  createApprovalHandler: vi.fn(() => vi.fn()),
  setBeaconApproved: vi.fn(),
  isBeaconApproved: vi.fn(() => false),
  isCoordinatorTrusted: vi.fn(() => false),
}));

vi.mock('../src/registration.js', () => ({
  startBeaconRegistration: vi.fn(() => ({
    start: vi.fn(),
    stop: vi.fn(),
    hasRegistered: vi.fn(() => false),
  })),
}));

vi.mock('../src/fingerprint-announce.js', () => ({
  announceFingerprint: vi.fn(),
}));

vi.mock('../src/spawner.js', () => ({
  initSpawner: vi.fn(),
  cleanupAllSpawns: vi.fn(),
}));

vi.mock('../src/spawn-roots.js', () => ({
  initSpawnRoots: vi.fn(async () => {}),
  rescanSpawnRoots: vi.fn(async () => {}),
  setSpawnRootsChangeListener: vi.fn(),
}));

vi.mock('../src/ws-server.js', () => ({
  registerWebSocketServer: vi.fn(async () => {}),
  startMessageCleanup: vi.fn(),
}));

vi.mock('../src/coordinator-ws.js', () => ({
  startCoordinatorWsClient: vi.fn(),
}));

vi.mock('../src/fragments-sweep.js', () => ({
  startFragmentTtlSweep: vi.fn(),
  stopFragmentTtlSweep: vi.fn(),
}));

vi.mock('../src/spawn-reconcile.js', () => ({
  startSpawnReconcile: vi.fn(),
  stopSpawnReconcile: vi.fn(),
}));

vi.mock('../src/agent-reaper.js', () => ({
  startAgentReaper: vi.fn(),
  stopAgentReaper: vi.fn(),
}));

vi.mock('../src/session-end.js', () => ({
  configureSessionEndHook: vi.fn(),
}));

vi.mock('../src/beacon-info.js', () => ({
  setSessionKeyDisplaced: vi.fn(),
}));

const { main, parseArgs } = await import('../src/index.js');

const originalArgv = process.argv;
let tempDir = '';

const mockExit = vi
  .spyOn(process, 'exit')
  .mockImplementation((() => undefined) as never);

const processHandlers = new Map<string, (arg?: unknown) => void>();
vi.spyOn(process, 'on').mockImplementation(((
  event: string,
  handler: (arg?: unknown) => void
) => {
  processHandlers.set(event, handler);
  return process;
}) as never);

beforeEach(async () => {
  vi.clearAllMocks();
  processHandlers.clear();
  tempDir = await mkdtemp(path.join(tmpdir(), 'beacon-pat-'));
  process.argv = [
    'node',
    'drone-beacon',
    '--config-dir',
    tempDir,
    '--coordinator-host',
    '127.0.0.1',
    '--coordinator-port',
    '3456',
    '--pre-approval-token-path',
    path.join(tempDir, 'token.json'),
  ];
});

afterEach(async () => {
  process.argv = originalArgv;
  await rm(tempDir, { recursive: true, force: true });
});

describe('beacon pre-approval bootstrap', () => {
  it('exits 1 and does not serve when the redemption throws', async () => {
    mockRedeem.mockRejectedValue(new Error('Token already used'));

    await main();

    expect(mockRedeem).toHaveBeenCalledTimes(1);
    expect(mockExit).toHaveBeenCalledWith(1);
    expect(mockExit).not.toHaveBeenCalledWith(0);
    expect(mockFastify).not.toHaveBeenCalled();
    expect(mockListen).not.toHaveBeenCalled();
  });

  it('exits 0 and does not serve after a successful redemption', async () => {
    mockRedeem.mockResolvedValue(undefined);

    await main();

    expect(mockRedeem).toHaveBeenCalledTimes(1);
    expect(mockExit).toHaveBeenCalledWith(0);
    expect(mockFastify).not.toHaveBeenCalled();
    expect(mockListen).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith(
      'Pre-approval complete. Exiting.'
    );
  });

  it('passes the beacon identity options to the redemption', async () => {
    mockRedeem.mockResolvedValue(undefined);

    await main();

    expect(mockRedeem).toHaveBeenCalledWith(
      expect.objectContaining({
        dataDir: tempDir,
        tokenPath: path.join(tempDir, 'token.json'),
        identityFilename: 'beacon-identity.json',
        tlsServiceName: 'beacon',
        coordinatorUrl: 'https://127.0.0.1:3456',
        port: 3457,
      })
    );
  });

  it('installs process-level handlers that exit 1', async () => {
    mockRedeem.mockResolvedValue(undefined);

    await main();

    const onRejection = processHandlers.get('unhandledRejection');
    const onException = processHandlers.get('uncaughtException');
    expect(onRejection).toBeDefined();
    expect(onException).toBeDefined();

    onRejection!(new Error('boom'));
    expect(mockExit).toHaveBeenCalledWith(1);

    mockExit.mockClear();
    onException!(new Error('boom'));
    expect(mockExit).toHaveBeenCalledWith(1);
  });
});

describe('parseArgs unknown flags', () => {
  it('warns and names an unrecognized argument instead of dropping it', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      process.argv = ['node', 'drone-beacon', '--totally-unknown'];
      const config = await parseArgs();
      expect(warnSpy).toHaveBeenCalledWith(
        'Ignoring unknown argument: --totally-unknown'
      );
      expect(config.port).toBe(3457);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does not warn for a recognized argument', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      process.argv = ['node', 'drone-beacon', '--port', '4000'];
      const config = await parseArgs();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(config.port).toBe(4000);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
