import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { setupDb, teardownDb } from './setup.js';
import { buildTestApp } from './app-helper.js';
import type { FastifyInstance } from 'fastify';
import { setCoordinatorClient } from '../src/routes/context.js';
import type { CoordinatorClient } from '../src/coordinator-client.js';
import { upsertMacroFromCoordinator } from '../src/db/index.js';

vi.mock('../src/ws-server.js', () => ({
  isLocalConnection: vi.fn().mockReturnValue(true),
  isAgentConnected: vi.fn().mockReturnValue(false),
  getConnectedAgents: vi.fn().mockReturnValue([]),
  getConnection: vi.fn().mockReturnValue(undefined),
  sendToAgent: vi.fn(),
  sendToChannel: vi.fn(),
  registerWebSocketServer: vi.fn(),
  startMessageCleanup: vi.fn(),
  pushFragmentToAgent: vi.fn(),
  pushFragmentSyncToAllConnected: vi.fn(),
}));

let app: FastifyInstance;

function makeFakeClient(
  overrides: Partial<CoordinatorClient> = {}
): CoordinatorClient {
  return {
    getBaseUrl: () => 'http://coordinator:3456',
    getFetch: () => fetch as typeof fetch,
    ...overrides,
  } as unknown as CoordinatorClient;
}

const BODY = (id: string, description = `Macro ${id}`) =>
  `#! /${id} ${description}\n/exec echo ${id}`;

beforeEach(async () => {
  await setupDb();
  app = await buildTestApp();
});

afterEach(async () => {
  setCoordinatorClient(undefined);
  await app.close();
  await teardownDb();
});

describe('Beacon macro routes', () => {
  it('creates a macro with a derived description', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: BODY('deploy', 'Ship it') },
    });
    expect(res.statusCode).toBe(201);
    const created = JSON.parse(res.body);
    expect(created.id).toBe('deploy');
    expect(created.description).toBe('Ship it');
    expect(created.scope).toBe('local');
  });

  it('rejects an invalid body with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: 'not a macro' },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBeTruthy();
  });

  it('rejects a reserved id with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'exit', body: BODY('exit') },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(/reserved/);
  });

  it('lists macros and fetches one by id', async () => {
    await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: BODY('deploy') },
    });

    const list = await app.inject({ method: 'GET', url: '/macros' });
    expect(list.statusCode).toBe(200);
    expect(JSON.parse(list.body)).toHaveLength(1);

    const one = await app.inject({ method: 'GET', url: '/macros/deploy' });
    expect(one.statusCode).toBe(200);
    expect(JSON.parse(one.body).id).toBe('deploy');
  });

  it('404s a GET for an unknown id', async () => {
    const res = await app.inject({ method: 'GET', url: '/macros/missing' });
    expect(res.statusCode).toBe(404);
  });

  it('updates a macro and re-derives the description', async () => {
    await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: BODY('deploy', 'First') },
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/macros/deploy',
      payload: { body: BODY('deploy', 'Second') },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).description).toBe('Second');
  });

  it('404s a PUT for an unknown id', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/macros/missing',
      payload: { body: BODY('missing') },
    });
    expect(res.statusCode).toBe(404);
  });

  it('rejects an invalid update body with 400', async () => {
    await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: BODY('deploy') },
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/macros/deploy',
      payload: { body: 'garbage' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('deletes a macro and 404s an unknown id', async () => {
    await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: BODY('deploy') },
    });

    const del = await app.inject({ method: 'DELETE', url: '/macros/deploy' });
    expect(del.statusCode).toBe(200);

    const list = await app.inject({ method: 'GET', url: '/macros' });
    expect(JSON.parse(list.body)).toHaveLength(0);

    const missing = await app.inject({
      method: 'DELETE',
      url: '/macros/deploy',
    });
    expect(missing.statusCode).toBe(404);
  });

  it('pushes a local macro to the coordinator on create and delete', async () => {
    const pushMacro = vi.fn().mockResolvedValue(undefined);
    const deleteMacro = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(
      makeFakeClient({ pushMacro, deleteMacro } as unknown as CoordinatorClient)
    );

    await app.inject({
      method: 'POST',
      url: '/macros',
      payload: { id: 'deploy', body: BODY('deploy') },
    });
    expect(pushMacro).toHaveBeenCalledTimes(1);

    await app.inject({ method: 'DELETE', url: '/macros/deploy' });
    expect(deleteMacro).toHaveBeenCalledWith('deploy');
  });

  function seedCoordinatorMacro(id: string): void {
    upsertMacroFromCoordinator({
      id,
      description: 'Remote',
      body: BODY(id),
      scope: 'coordinator',
      createdAt: 1,
      updatedAt: 1,
    });
  }

  it('does not push a coordinator-scoped macro update', async () => {
    const pushMacro = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(
      makeFakeClient({ pushMacro } as unknown as CoordinatorClient)
    );

    seedCoordinatorMacro('remote');

    await app.inject({
      method: 'PUT',
      url: '/macros/remote',
      payload: { body: BODY('remote', 'Updated') },
    });
    expect(pushMacro).not.toHaveBeenCalled();
  });

  it('propagates a coordinator-scoped macro delete to the coordinator', async () => {
    const deleteMacro = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(
      makeFakeClient({ deleteMacro } as unknown as CoordinatorClient)
    );

    seedCoordinatorMacro('remote');

    await app.inject({ method: 'DELETE', url: '/macros/remote' });
    expect(deleteMacro).toHaveBeenCalledWith('remote');
  });
});
