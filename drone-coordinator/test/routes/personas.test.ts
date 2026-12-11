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

describe('Persona Routes', () => {
  const validPersona = {
    id: 'test-persona',
    name: 'Test Persona',
    description: 'A test persona',
    systemPrompt: 'You are a test persona.',
  };

  it('POST /personas creates a persona', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: validPersona,
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.id).toBe('test-persona');
    expect(body.scope).toBe('coordinator');
  });

  it('POST /personas rejects an unclosed frontmatter fence with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: {
        id: 'broken',
        name: 'Broken',
        description: 'broken',
        systemPrompt: '---\nname: broken\ntools:\n  - file__*\nBody, no close',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(/never closes/);
  });

  it('POST /personas accepts a duplicate-key warning', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: {
        id: 'dupe',
        name: 'Dupe',
        description: 'dupe',
        systemPrompt:
          '---\nname: dupe\ntoolCallLimit: 30\ntoolCallLimit: 10\n---\nBody',
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it('GET /personas lists personas', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/personas',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBe(1);
  });

  it('GET /personas/:id returns a persona', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/personas/test-persona',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('test-persona');
  });

  it('GET /personas/:id returns 404 for missing persona', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/personas/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /personas/:id updates a persona', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/personas/test-persona',
      payload: {
        systemPrompt:
          '---\nname: test-persona\ndescription: Updated\n---\nBody',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).description).toBe('Updated');
  });

  it('PUT /personas/:id returns 404 for missing persona', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/personas/nonexistent',
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /personas/:id rejects an unclosed frontmatter fence with 400', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/personas/test-persona',
      payload: {
        systemPrompt: '---\nname: test-persona\ndescription: Updated\nBody',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(/never closes/);
  });

  it('DELETE /personas/:id deletes a persona', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/personas/test-persona',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /personas/:id returns 404 for missing persona', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/personas/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});
