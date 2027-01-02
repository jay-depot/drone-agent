import { describe, expect, it, afterEach } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { loadOrCreateTlsIdentity } from '../src/tls.js';
import {
  createCoordinatorFetch,
  createPinnedFetch,
} from '../src/coordinator-fetch.js';

const servers: (http.Server | https.Server)[] = [];
const dirs: string[] = [];

const startHttpServer = async (
  handler: http.RequestListener
): Promise<{ url: string; server: http.Server }> => {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, server };
};

const startHttpsServer = async (
  handler: http.RequestListener,
  certPem: string,
  keyPem: string
): Promise<{ url: string; server: https.Server }> => {
  const server = https.createServer({ cert: certPem, key: keyPem }, handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `https://127.0.0.1:${port}`, server };
};

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      server =>
        new Promise<void>(resolve => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true })));
});

describe('createPinnedFetch', () => {
  it('resolves a normal HTTP response', async () => {
    const { url } = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    const res = await createPinnedFetch({ baseUrl: url })('/api/beacons');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('rejects with a clear message when the response exceeds timeoutMs', async () => {
    const { url } = await startHttpServer(() => {
      // Deliberately never respond.
    });

    const fetchFn = createCoordinatorFetch(url, undefined, undefined, 120);

    await expect(fetchFn('/api/beacons')).rejects.toThrow(
      'coordinator did not respond within 120 ms'
    );
  });

  it('accepts a self-signed peer whose exact PEM is pinned as ca', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'drone-fetch-'));
    dirs.push(dir);
    const identity = await loadOrCreateTlsIdentity(dir, 'coordinator');
    const { url } = await startHttpsServer(
      (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      },
      identity.certPem,
      identity.keyPem
    );

    const res = await createPinnedFetch({
      baseUrl: url,
      expectedCertPem: identity.certPem,
    })('/api/beacons');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('refuses a peer whose certificate does not match the pinned ca', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'drone-fetch-'));
    dirs.push(dir);
    const peer = await loadOrCreateTlsIdentity(dir, 'coordinator');
    const wrong = await loadOrCreateTlsIdentity(dir, 'beacon');
    const { url } = await startHttpsServer(
      (_req, res) => {
        res.writeHead(200);
        res.end('ok');
      },
      peer.certPem,
      peer.keyPem
    );

    await expect(
      createPinnedFetch({ baseUrl: url, expectedCertPem: wrong.certPem })(
        '/api/beacons'
      )
    ).rejects.toThrow();
  });

  it('rejects an HTTPS request with no pinned certificate', async () => {
    await expect(
      createPinnedFetch({ baseUrl: 'https://127.0.0.1:1' })('/api/beacons')
    ).rejects.toThrow(/requires a pinned certificate/);
  });

  it('createCoordinatorFetch delegates to createPinnedFetch', async () => {
    const { url } = await startHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });

    const viaWrapper = await createCoordinatorFetch(url)('/api/beacons');
    const viaPinned = await createPinnedFetch({ baseUrl: url })('/api/beacons');

    expect(viaWrapper.status).toBe(viaPinned.status);
    expect(await viaWrapper.json()).toEqual(await viaPinned.json());
  });
});
