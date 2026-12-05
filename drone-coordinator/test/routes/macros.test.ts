import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { setupDb, teardownDb } from '../setup.js';
import { buildTestApp } from '../app-helper.js';
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;

beforeEach(async () => {
  await setupDb();
  app = await buildTestApp();
});

afterEach(async () => {
  await app.close();
  await teardownDb();
});

describe('Macro Routes', () => {
  const validMacro = {
    id: 'deploy',
    body: '#! /deploy Deploy the app\n/exec pnpm deploy',
  };

  it('POST /macros creates a coordinator-scoped macro', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: validMacro,
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.id).toBe('deploy');
    expect(body.scope).toBe('coordinator');
    expect(body.description).toBe('Deploy the app');
  });

  it('POST /macros returns 400 for an invalid body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: { id: 'bad', body: 'not a macro' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('POST /macros returns 400 for a reserved id', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: { id: 'exit', body: '#! /exit Nope\n/help' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('GET /macros lists macros', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: validMacro,
    });
    const res = await app.inject({ method: 'GET', url: '/api/macros' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /macros/:id returns a macro', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: validMacro,
    });
    const res = await app.inject({ method: 'GET', url: '/api/macros/deploy' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('deploy');
  });

  it('GET /macros/:id returns 404 for a missing macro', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/macros/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /macros/:id updates the body and description', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: validMacro,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/macros/deploy',
      payload: { body: '#! /deploy Ship it now\n/exec pnpm ship' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.description).toBe('Ship it now');
    expect(body.body).toContain('pnpm ship');
  });

  it('PUT /macros/:id returns 404 for a missing macro', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/macros/nonexistent',
      payload: { body: validMacro.body },
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /macros/:id returns 400 for an invalid body', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: validMacro,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/macros/deploy',
      payload: { body: 'not a macro' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('DELETE /macros/:id deletes a macro', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/macros',
      payload: validMacro,
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/macros/deploy',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /macros/:id returns 404 for a missing macro', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/macros/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});
