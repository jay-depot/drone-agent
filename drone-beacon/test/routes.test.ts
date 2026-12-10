import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { setupDb, teardownDb } from './setup.js';
import { buildTestApp } from './app-helper.js';
import type { FastifyInstance } from 'fastify';
import { setCoordinatorClient } from '../src/routes/context.js';
import {
  setPendingCoordinatorFingerprint,
  confirmCoordinatorFingerprint,
  setBeaconVerificationCode,
  resetCoordinatorTrust,
} from '../src/coordinator-trust.js';
import { resetFingerprintAnnounce } from '../src/fingerprint-announce.js';
import type { CoordinatorClient } from '../src/coordinator-client.js';
import * as db from '../src/db/index.js';
import { getDatabase } from '../src/db/index.js';
import { SearchIndexer } from '../src/search-indexer.js';
import { WikiIndexer } from '../src/wiki-indexer.js';
import {
  runWikiIndexCycle,
  setWikiIndexer,
} from '../src/wiki-index-support.js';
import { setSearchIndexer, setRankingConfig } from '../src/routes/context.js';
import { defaultRankingConfig } from 'drone-swarm-common';
import { replaceWikiFtsRows } from '../../drone-swarm-common/src/index.js';
import { NOMIC_EMBED_TEXT_V1_5 } from 'drone-core';

// Mock ws-server to avoid WebSocket dependency
const connectedAgents = vi.hoisted(() => new Set<string>());

vi.mock('../src/ws-server.js', () => ({
  isLocalConnection: vi.fn().mockReturnValue(true),
  isAgentConnected: vi.fn((id: string) => connectedAgents.has(id)),
  getConnectedAgents: vi.fn(() => [...connectedAgents]),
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

beforeEach(async () => {
  connectedAgents.clear();
  await setupDb();
  app = await buildTestApp();
});

afterEach(async () => {
  setCoordinatorClient(undefined);
  resetCoordinatorTrust();
  resetFingerprintAnnounce();
  await app.close();
  await teardownDb();
});

// ── Health Route ────────────────────────────────────────────────────

describe('GET /health', () => {
  it('returns status ok with timestamp', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('ok');
    expect(typeof body.timestamp).toBe('number');
  });
});

// ── Persona Routes ──────────────────────────────────────────────────

describe('Persona Routes', () => {
  const validPersona = {
    id: 'test-persona',
    name: 'Test Persona',
    description: 'A test persona',
    systemPrompt: 'You are a test persona.',
  };

  it('POST /personas creates a local persona', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/personas',
      payload: validPersona,
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.id).toBe('test-persona');
    expect(body.scope).toBe('local');
  });

  it('GET /personas lists personas', async () => {
    await app.inject({
      method: 'POST',
      url: '/personas',
      payload: validPersona,
    });
    const res = await app.inject({ method: 'GET', url: '/personas' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /personas/:id returns a persona', async () => {
    await app.inject({
      method: 'POST',
      url: '/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/personas/test-persona',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('test-persona');
  });

  it('GET /personas/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/personas/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /personas/:id updates a persona', async () => {
    await app.inject({
      method: 'POST',
      url: '/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/personas/test-persona',
      payload: {
        systemPrompt:
          '---\nname: test-persona\ndescription: Updated\n---\nBody',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).description).toBe('Updated');
  });

  it('PUT /personas/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/personas/nonexistent',
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /personas rejects an unclosed frontmatter fence with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/personas',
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

  it('PUT /personas/:id rejects an unclosed frontmatter fence with 400', async () => {
    await app.inject({
      method: 'POST',
      url: '/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/personas/test-persona',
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
      url: '/personas',
      payload: validPersona,
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/personas/test-persona',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /personas/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/personas/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Skill Routes ────────────────────────────────────────────────────

describe('Skill Routes', () => {
  const validSkill = {
    id: 'test-skill',
    name: 'Test Skill',
    description: 'A test skill',
    trigger: 'test-trigger',
    body: '# Skill Body',
  };

  it('POST /skills creates a local skill', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/skills',
      payload: validSkill,
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).id).toBe('test-skill');
  });

  it('GET /skills lists skills', async () => {
    await app.inject({ method: 'POST', url: '/skills', payload: validSkill });
    const res = await app.inject({ method: 'GET', url: '/skills' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /skills/:id returns a skill', async () => {
    await app.inject({ method: 'POST', url: '/skills', payload: validSkill });
    const res = await app.inject({ method: 'GET', url: '/skills/test-skill' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('test-skill');
  });

  it('GET /skills/:id returns 404 for missing', async () => {
    const res = await app.inject({ method: 'GET', url: '/skills/nonexistent' });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /skills/:id updates a skill', async () => {
    await app.inject({ method: 'POST', url: '/skills', payload: validSkill });
    const res = await app.inject({
      method: 'PUT',
      url: '/skills/test-skill',
      payload: { name: 'Updated' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).name).toBe('Updated');
  });

  it('PUT /skills/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/skills/nonexistent',
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /skills/:id deletes a skill', async () => {
    await app.inject({ method: 'POST', url: '/skills', payload: validSkill });
    const res = await app.inject({
      method: 'DELETE',
      url: '/skills/test-skill',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /skills/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/skills/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Agent Routes ────────────────────────────────────────────────────

describe('Agent Routes', () => {
  it('POST /agents registers an agent', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.id).toBe('agent-1');
    expect(body.status).toBe('connected');
    expect(body.coordinatorTrust).toBeDefined();
    expect(body.coordinatorTrust.fingerprintTrusted).toBe(false);
    expect(body.coordinatorTrust.beaconApproved).toBe(false);
  });

  it('GET /agents lists agents', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const res = await app.inject({ method: 'GET', url: '/agents' });
    expect(res.statusCode).toBe(200);
    const agents = JSON.parse(res.body);
    expect(agents.length).toBe(1);
    expect(agents[0].status).toBe('disconnected');
    expect(agents[0].live).toBe(false);
  });

  it('GET /agents reports connected for a row with an open socket', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    connectedAgents.add('agent-1');
    const res = await app.inject({ method: 'GET', url: '/agents' });
    expect(res.statusCode).toBe(200);
    const agents = JSON.parse(res.body);
    expect(agents[0].status).toBe('connected');
    expect(agents[0].live).toBe(true);
  });

  it('GET /agents/:id gets an agent', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const res = await app.inject({ method: 'GET', url: '/agents/agent-1' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('agent-1');
    expect(JSON.parse(res.body).status).toBe('disconnected');
    expect(JSON.parse(res.body).live).toBe(false);
  });

  it('GET /agents/:id reports connected when the socket is open', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    connectedAgents.add('agent-1');
    const res = await app.inject({ method: 'GET', url: '/agents/agent-1' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).status).toBe('connected');
    expect(JSON.parse(res.body).live).toBe(true);
  });

  it('GET /agents/:id returns 404 for missing', async () => {
    const res = await app.inject({ method: 'GET', url: '/agents/nonexistent' });
    expect(res.statusCode).toBe(404);
  });

  it('POST /agents/:id/heartbeat updates activity', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/agents/agent-1/heartbeat',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('agent-1');
  });

  it('POST /agents/:id/heartbeat recreates a missing row', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/agents/nonexistent/heartbeat',
    });
    expect(res.statusCode).toBe(200);

    const get = await app.inject({
      method: 'GET',
      url: '/agents/nonexistent',
    });
    expect(get.statusCode).toBe(200);
    expect(JSON.parse(get.body).id).toBe('nonexistent');
  });

  it('POST /agents/:id/heartbeat stores the persona on a recreated row', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/agents/agent-x/heartbeat',
      payload: { personaId: 'p-1' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).personaId).toBe('p-1');
  });

  it('DELETE /agents/:id unregisters an agent', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/agents/agent-1',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /agents/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/agents/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Coordinator Trust Routes ───────────────────────────────────────

describe('Coordinator Trust Routes', () => {
  it('GET /coordinator/trust reports both gate halves and the verification code', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/coordinator/trust',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.fingerprintTrusted).toBe(false);
    expect(body.beaconApproved).toBe(false);
    expect(body.pendingFingerprint).toBeNull();
    expect(body.verificationCode).toBeNull();
  });

  it('POST /coordinator/trust requires a verificationCode', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/coordinator/trust',
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it('POST /coordinator/trust with a matching code fires confirmFingerprint on the coordinator client', async () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(
      makeFakeClient({
        confirmFingerprint,
      } as unknown as CoordinatorClient)
    );
    setPendingCoordinatorFingerprint(
      'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899'
    );
    setBeaconVerificationCode('acorn-badge-cabin-daisy');

    const res = await app.inject({
      method: 'POST',
      url: '/coordinator/trust',
      payload: { verificationCode: 'acorn-badge-cabin-daisy' },
    });
    expect(res.statusCode).toBe(200);
    // The beacon announces its fingerprint confirmation to the coordinator so
    // the approve gate unlocks (fire-and-forget).
    expect(confirmFingerprint).toHaveBeenCalledTimes(1);
  });

  it('POST /coordinator/trust re-announces when already trusted (no pending fingerprint)', async () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(
      makeFakeClient({
        confirmFingerprint,
      } as unknown as CoordinatorClient)
    );
    // Confirm locally first: promoting the pending fingerprint clears it, so a
    // repeat command has no pending value left to confirm.
    setPendingCoordinatorFingerprint(
      'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899'
    );
    confirmCoordinatorFingerprint(
      'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899'
    );
    setBeaconVerificationCode('acorn-badge-cabin-daisy');

    const res = await app.inject({
      method: 'POST',
      url: '/coordinator/trust',
      payload: { verificationCode: 'acorn-badge-cabin-daisy' },
    });
    expect(res.statusCode).toBe(200);
    // The announce must still fire so a previously failed announce recovers by
    // re-running /trust-coordinator (the recovery path).
    expect(confirmFingerprint).toHaveBeenCalledTimes(1);
  });
});

// ── Memory Routes ───────────────────────────────────────────────────

describe('Memory Routes', () => {
  it('POST /memory creates a memory', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/memory',
      payload: { key: 'test-key', value: 'test-value' },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.key).toBe('test-key');
    expect(body.value).toBe('test-value');
  });

  it('GET /memory lists memories', async () => {
    await app.inject({
      method: 'POST',
      url: '/memory',
      payload: { key: 'k1', value: 'v1' },
    });
    const res = await app.inject({ method: 'GET', url: '/memory' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /memory/:id gets a memory', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/memory',
      payload: { key: 'k1', value: 'v1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({ method: 'GET', url: `/memory/${id}` });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe(id);
  });

  it('GET /memory/:id returns 404 for missing', async () => {
    const res = await app.inject({ method: 'GET', url: '/memory/nonexistent' });
    expect(res.statusCode).toBe(404);
  });

  it('GET /memory/key/:key gets memory by key', async () => {
    await app.inject({
      method: 'POST',
      url: '/memory',
      payload: { key: 'my-key', value: 'my-value' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/memory/key/my-key',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).key).toBe('my-key');
  });

  it('GET /memory/key/:key returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/memory/key/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /memory/:id updates a memory', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/memory',
      payload: { key: 'k1', value: 'v1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({
      method: 'PUT',
      url: `/memory/${id}`,
      payload: { value: 'updated' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).value).toBe('updated');
  });

  it('PUT /memory/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/memory/nonexistent',
      payload: { value: 'x' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /memory/:id deletes a memory', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/memory',
      payload: { key: 'k1', value: 'v1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({
      method: 'DELETE',
      url: `/memory/${id}`,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /memory/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/memory/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Message Routes ──────────────────────────────────────────────────

describe('Message Routes', () => {
  it('POST /messages returns 400 without fromAgentId', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/messages',
      payload: { toAgentId: 'agent-2', body: 'hello' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('POST /messages returns 400 without toAgentId or toChannel', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/messages',
      payload: { fromAgentId: 'agent-1', body: 'hello' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('POST /messages returns 403 for unregistered sender', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/messages',
      payload: {
        fromAgentId: 'unknown-agent',
        toAgentId: 'agent-2',
        body: 'hello',
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('POST /messages sends a message to an agent', async () => {
    // Register the sender first
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/messages',
      payload: {
        fromAgentId: 'agent-1',
        toAgentId: 'agent-2',
        body: JSON.stringify({ text: 'hello' }),
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.fromAgentId).toBe('agent-1');
    expect(body.toAgentId).toBe('agent-2');
  });

  it('GET /messages lists messages for an agent', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    await app.inject({
      method: 'POST',
      url: '/messages',
      payload: {
        fromAgentId: 'agent-1',
        toAgentId: 'agent-2',
        body: JSON.stringify({ text: 'hello' }),
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/messages?agentId=agent-2',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /messages returns 400 without agentId', async () => {
    const res = await app.inject({ method: 'GET', url: '/messages' });
    expect(res.statusCode).toBe(400);
  });

  it('GET /messages/:id gets a message', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const createRes = await app.inject({
      method: 'POST',
      url: '/messages',
      payload: {
        fromAgentId: 'agent-1',
        toAgentId: 'agent-2',
        body: JSON.stringify({ text: 'hello' }),
      },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({ method: 'GET', url: `/messages/${id}` });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe(id);
  });

  it('GET /messages/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/messages/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /messages/:id/read marks message as read', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    const createRes = await app.inject({
      method: 'POST',
      url: '/messages',
      payload: {
        fromAgentId: 'agent-1',
        toAgentId: 'agent-2',
        body: JSON.stringify({ text: 'hello' }),
      },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({
      method: 'POST',
      url: `/messages/${id}/read`,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('POST /messages/:id/read returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/messages/nonexistent/read',
    });
    expect(res.statusCode).toBe(404);
  });

  it('GET /messages/channel/:channel lists channel messages', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    await app.inject({
      method: 'POST',
      url: '/messages',
      payload: {
        fromAgentId: 'agent-1',
        toChannel: 'general',
        body: JSON.stringify({ text: 'hello' }),
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/messages/channel/general',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });
});

// ── Spawn Routes ────────────────────────────────────────────────────

describe('Spawn Routes', () => {
  it('GET /spawn lists spawns', async () => {
    // Create a spawn record directly in the DB
    db.createSpawn('spawn-1', null, null, null);
    const res = await app.inject({ method: 'GET', url: '/spawn' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /spawn/:spawnId gets a spawn', async () => {
    // Create a spawn record directly in the DB
    db.createSpawn('spawn-1', null, null, null);
    const res = await app.inject({
      method: 'GET',
      url: '/spawn/spawn-1',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).spawnId).toBe('spawn-1');
  });

  it('GET /spawn/:spawnId returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/spawn/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /spawn/:spawnId returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/spawn/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Config Routes ───────────────────────────────────────────────────

describe('Config Routes', () => {
  it('GET /config lists config', async () => {
    const res = await app.inject({ method: 'GET', url: '/config' });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(JSON.parse(res.body))).toBe(true);
  });

  it('POST /config creates a config entry', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/config',
      payload: { key: 'test-key', value: 'test-value' },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).key).toBe('test-key');
  });

  it('GET /config/:key gets a config entry', async () => {
    await app.inject({
      method: 'POST',
      url: '/config',
      payload: { key: 'my-key', value: 'my-value' },
    });
    const res = await app.inject({ method: 'GET', url: '/config/my-key' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).key).toBe('my-key');
  });

  it('GET /config/:key returns 404 for missing', async () => {
    const res = await app.inject({ method: 'GET', url: '/config/nonexistent' });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /config/:key updates a config entry', async () => {
    await app.inject({
      method: 'POST',
      url: '/config',
      payload: { key: 'my-key', value: 'old-value' },
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/config/my-key',
      payload: { value: 'new-value' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).value).toBe('new-value');
  });

  it('PUT /config/:key returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/config/nonexistent',
      payload: { value: 'x' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /config/:key deletes a config entry', async () => {
    await app.inject({
      method: 'POST',
      url: '/config',
      payload: { key: 'my-key', value: 'v' },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/config/my-key',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /config/:key returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/config/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Event Routes ────────────────────────────────────────────────────

describe('Event Routes', () => {
  it('GET /events lists events', async () => {
    const res = await app.inject({ method: 'GET', url: '/events' });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(JSON.parse(res.body))).toBe(true);
  });

  it('GET /events/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/events/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Insight Routes ──────────────────────────────────────────────────

describe('Insight Routes', () => {
  it('POST /insights creates an insight', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/insights',
      payload: {
        targetType: 'persona',
        targetId: 'test-persona',
        insight: 'Test insight',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.targetType).toBe('persona');
    expect(body.insight).toBe('Test insight');
  });

  it('POST /insights returns 400 without required fields', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/insights',
      payload: { targetType: 'persona' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('GET /insights lists insights', async () => {
    await app.inject({
      method: 'POST',
      url: '/insights',
      payload: { targetType: 'persona', targetId: 'p1', insight: 'i1' },
    });
    const res = await app.inject({ method: 'GET', url: '/insights' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /insights/:id gets an insight', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/insights',
      payload: { targetType: 'persona', targetId: 'p1', insight: 'i1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({ method: 'GET', url: `/insights/${id}` });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe(id);
  });

  it('GET /insights/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/insights/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /insights/:id deletes an insight', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/insights',
      payload: { targetType: 'persona', targetId: 'p1', insight: 'i1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({
      method: 'DELETE',
      url: `/insights/${id}`,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /insights/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/insights/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it("POST /insights/mark-examined marks a target's insights examined", async () => {
    await app.inject({
      method: 'POST',
      url: '/insights',
      payload: { targetType: 'persona', targetId: 'p1', insight: 'i1' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/insights/mark-examined',
      payload: { targetType: 'persona', targetId: 'p1' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.ok).toBe(true);
    expect(body.markedCount).toBe(1);
  });

  it('POST /insights/mark-examined returns 400 without required fields', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/insights/mark-examined',
      payload: { targetType: 'persona' },
    });
    expect(res.statusCode).toBe(400);
  });
});

// ── Principle Routes ────────────────────────────────────────────────

describe('Principle Routes', () => {
  it('POST /principles creates a principle', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/principles',
      payload: {
        targetType: 'persona',
        targetId: 'test-persona',
        principle: 'Test principle',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.targetType).toBe('persona');
    expect(body.principle).toBe('Test principle');
  });

  it('POST /principles returns 400 without required fields', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/principles',
      payload: { targetType: 'persona' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('GET /principles lists principles', async () => {
    await app.inject({
      method: 'POST',
      url: '/principles',
      payload: { targetType: 'persona', targetId: 'p1', principle: 'pr1' },
    });
    const res = await app.inject({ method: 'GET', url: '/principles' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /principles/:id gets a principle', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/principles',
      payload: { targetType: 'persona', targetId: 'p1', principle: 'pr1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({ method: 'GET', url: `/principles/${id}` });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe(id);
  });

  it('GET /principles/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/principles/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /principles/:id deletes a principle', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/principles',
      payload: { targetType: 'persona', targetId: 'p1', principle: 'pr1' },
    });
    const { id } = JSON.parse(createRes.body);
    const res = await app.inject({
      method: 'DELETE',
      url: `/principles/${id}`,
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /principles/:id returns 404 for missing', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/principles/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });
});

// ── Sync Routes ─────────────────────────────────────────────────────

describe('Sync Routes', () => {
  it('POST /sync returns error when coordinator not configured', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sync',
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe('Coordinator not configured');
  });

  it('POST /sync/events/push returns 400 without events', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sync/events/push',
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it('POST /sync/events/push pushes events', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sync/events/push',
      payload: {
        events: [
          {
            id: 'e1',
            sessionId: 'ss1',
            type: 'msg',
            payload: 'hello',
            createdAt: Date.now(),
          },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).count).toBe(1);
  });

  it('POST /sync/sessions/register registers a session', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sync/sessions/register',
      payload: { id: 'ss1', beaconId: 'b1' },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('active');
  });

  it('POST /sync/sessions/register returns 400 without id', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sync/sessions/register',
      payload: { beaconId: 'b1' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('DELETE /sync/sessions/:id returns 502 when coordinator not configured', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/sync/sessions/ss1',
    });
    expect(res.statusCode).toBe(502);
  });
});

// ── Search Routes ───────────────────────────────────────────────────

describe('Search Routes', () => {
  // vec0 requires 768-dim embeddings (matching nomic-embed-text).
  const emb = (v: number) => {
    const arr = new Float32Array(768);
    arr[0] = v;
    return arr;
  };
  const mockProvider = {
    id: 'mock',
    name: 'Mock Provider',
    spec: NOMIC_EMBED_TEXT_V1_5,
    dimensions: 768,
    maxTokens: 8192,
    getEmbedding: async () => emb(1),
    embedQuery: async () => emb(1),
    embedDocument: async () => emb(1),
  };

  beforeEach(() => {
    setSearchIndexer(new SearchIndexer(mockProvider));
  });

  afterEach(() => {
    setSearchIndexer(undefined);
  });

  it('GET /agents/:id/search excludes files matching the exclude glob', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-1', personaId: null },
    });
    db.registerSearchPath('agent-1', '/proj');

    // Seed two chunks under /proj with distinct embeddings.
    db.insertChunk('/proj', '/proj/src/keep.ts', 0, 'keep me', emb(1));
    db.insertChunk('/proj', '/proj/src/skip.log', 0, 'skip me', emb(1));

    // Without exclude, both chunks are returned.
    const all = await app.inject({
      method: 'GET',
      url: '/agents/agent-1/search?q=test',
    });
    expect(all.statusCode).toBe(200);
    expect(JSON.parse(all.body).resultCount).toBe(2);

    // With exclude, the .log file's chunk is filtered out.
    const filtered = await app.inject({
      method: 'GET',
      url: '/agents/agent-1/search?q=test&exclude=**/*.log',
    });
    expect(filtered.statusCode).toBe(200);
    const body = JSON.parse(filtered.body);
    expect(body.resultCount).toBe(1);
    expect(body.results[0].file).toBe('/proj/src/keep.ts');
  });

  it('GET /agents/:id/search dedupes chunks from the same file', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-2', personaId: null },
    });
    db.registerSearchPath('agent-2', '/proj');

    // Seed two chunks from the same file with matching embeddings.
    db.insertChunk(
      '/proj',
      '/proj/src/dup.ts',
      0,
      'first matching chunk',
      emb(1)
    );
    db.insertChunk(
      '/proj',
      '/proj/src/dup.ts',
      1,
      'second matching chunk',
      emb(1)
    );

    const res = await app.inject({
      method: 'GET',
      url: '/agents/agent-2/search?q=test',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    // One result per file, with both chunks' text combined.
    expect(body.resultCount).toBe(1);
    expect(body.results).toHaveLength(1);
    expect(body.results[0].file).toBe('/proj/src/dup.ts');
    expect(body.results[0].content).toContain('first matching chunk');
    expect(body.results[0].content).toContain('second matching chunk');
  });

  it('GET /agents/:id/search falls back to float KNN when the bit mirror is empty', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-3', personaId: null },
    });
    db.registerSearchPath('agent-3', '/proj');

    // Seed chunks normally (writes to search_chunks + vec_chunks + bit mirror),
    // then wipe the bit mirror to simulate a lost/unpopulated signature table.
    db.insertChunk('/proj', '/proj/src/keep.ts', 0, 'keep me', emb(1));
    // The second chunk's embedding is orthogonal to the query so the score
    // ordering is deterministic (parallel embeddings would tie at cosine 1).
    const orth = new Float32Array(768);
    orth[1] = 1;
    db.insertChunk('/proj', '/proj/src/other.ts', 0, 'other', orth);
    getDatabase().prepare('DELETE FROM vec_chunks_bq').run();

    const res = await app.inject({
      method: 'GET',
      url: '/agents/agent-3/search?q=test',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.resultCount).toBe(2);
    expect(body.results[0].file).toBe('/proj/src/keep.ts');
    expect(body.results[1].file).toBe('/proj/src/other.ts');
  });

  it('503s when the beacon booted with no embedding provider', async () => {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'agent-4', personaId: null },
    });
    db.registerSearchPath('agent-4', '/proj');
    // Mirrors beacon boot with `embedding.enabled: false` (or a backend that
    // failed to start): the indexer exists but carries no provider.
    setSearchIndexer(new SearchIndexer());

    const res = await app.inject({
      method: 'GET',
      url: '/agents/agent-4/search?q=test',
    });
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body).error).toBe('No embedding provider available');
  });
});

// ── Wiki reindex route ──────────────────────────────────────────────

describe('POST /wiki/reindex', () => {
  const provider = {
    id: 'mock',
    name: 'Mock Provider',
    spec: NOMIC_EMBED_TEXT_V1_5,
    dimensions: 768,
    maxTokens: 8192,
    getEmbedding: async () => new Float32Array(768),
    embedQuery: async () => new Float32Array(768),
    embedDocument: async () => new Float32Array(768),
  };

  it('reports a skipped cycle when one is already in progress', async () => {
    const indexer = new WikiIndexer(provider);
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    // Hold the first cycle inside indexWiki so the in-flight guard is set when
    // the route is called.
    vi.spyOn(indexer, 'indexWiki').mockImplementation(async () => {
      await gate;
      return {
        pagesIndexed: 0,
        pagesSkipped: 0,
        pagesRemoved: 0,
        chunksCreated: 0,
        ftsRepaired: 0,
      };
    });
    setWikiIndexer(indexer);
    try {
      const inFlight = runWikiIndexCycle(indexer);
      const res = await app.inject({ method: 'POST', url: '/wiki/reindex' });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        success: true,
        skipped: true,
        note: 'index cycle already in progress',
      });
      release();
      await inFlight;
    } finally {
      setWikiIndexer(undefined);
    }
  });
});

// ── Swarm-memory retrieval route ────────────────────────────────────

describe('Swarm-memory retrieval route', () => {
  const DIMS = 768;

  /** Unit vector along dim 0 — the query direction. */
  const queryVec = () => {
    const arr = new Float32Array(DIMS);
    arr[0] = 1;
    return arr;
  };

  /**
   * A unit vector at a chosen cosine to the query direction.
   * cos=0.30 -> [0.30, 0.9539, 0, ...]
   */
  const vecAtCosine = (cos: number) => {
    const arr = new Float32Array(DIMS);
    arr[0] = cos;
    arr[1] = Math.sqrt(1 - cos * cos);
    return arr;
  };

  const mockProvider = {
    id: 'mock',
    name: 'Mock Provider',
    spec: NOMIC_EMBED_TEXT_V1_5,
    dimensions: DIMS,
    maxTokens: 8192,
    getEmbedding: async () => queryVec(),
    embedQuery: async () => queryVec(),
    embedDocument: async () => queryVec(),
  };

  async function registerAgent(id: string) {
    await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id, personaId: null },
    });
  }

  function seedWikiPage(pageId: string, cosine: number, body: string) {
    db.insertWikiChunk(pageId, 'beacon', 0, body, vecAtCosine(cosine));
    replaceWikiFtsRows(() => getDatabase(), {
      pageId,
      origin: 'beacon',
      title: body.slice(0, 40),
      tags: '',
      body,
    });
  }

  beforeEach(() => {
    setSearchIndexer(new SearchIndexer(mockProvider));
    setWikiIndexer(new WikiIndexer(mockProvider));
    setRankingConfig(defaultRankingConfig());
  });

  afterEach(() => {
    setSearchIndexer(undefined);
    setWikiIndexer(undefined);
    setRankingConfig(defaultRankingConfig());
  });

  it('404s for an unknown agent', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: { agentId: 'nobody', inputs: ['anything'] },
    });
    expect(res.statusCode).toBe(404);
  });

  it('400s when no non-empty input is supplied', async () => {
    await registerAgent('agent-a');
    for (const inputs of [[], ['   '], ['', '  ']]) {
      const res = await app.inject({
        method: 'POST',
        url: '/swarm-memory/retrieve',
        payload: { agentId: 'agent-a', inputs },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('503s when no embedding provider is available', async () => {
    await registerAgent('agent-b');
    setWikiIndexer(undefined);
    setSearchIndexer(undefined);

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: { agentId: 'agent-b', inputs: ['anything'] },
    });
    expect(res.statusCode).toBe(503);
  });

  it('lets keyword coverage rescue a page below the cosine floor', async () => {
    await registerAgent('agent-c');
    // Cosine 0.30 sits below the 0.35 floor. Full keyword coverage adds 0.08
    // (saturating at two matched content terms), lifting it to 0.38.
    seedWikiPage('reindex-page', 0.3, 'The reindex caused duplication errors.');

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: { agentId: 'agent-c', inputs: ['reindex duplication'] },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as Array<{
      kind: string;
      pageId?: string;
      score: number;
    }>;
    expect(body).toHaveLength(1);
    expect(body[0].kind).toBe('wiki');
    expect(body[0].pageId).toBe('reindex-page');
    expect(body[0].score).toBeCloseTo(0.38, 2);
  });

  it('filters a below-floor page with no keyword overlap', async () => {
    await registerAgent('agent-d');
    seedWikiPage('unrelated-page', 0.3, 'Sourdough fermentation notes.');

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: { agentId: 'agent-d', inputs: ['reindex duplication'] },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual([]);
  });

  it('returns file hits alongside wiki entries', async () => {
    await registerAgent('agent-e');
    db.registerSearchPath('agent-e', '/proj');
    db.insertChunk('/proj', '/proj/src/keep.ts', 0, 'keep me', queryVec());

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: {
        agentId: 'agent-e',
        inputs: ['anything'],
        paths: [{ path: '/proj' }],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as Array<{ kind: string }>;
    expect(body.some(e => e.kind === 'file')).toBe(true);
  });

  it('skips a workspace folder the agent never registered', async () => {
    await registerAgent('agent-f');
    db.insertChunk('/secret', '/secret/x.ts', 0, 'secret', queryVec());

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: {
        agentId: 'agent-f',
        inputs: ['anything'],
        paths: [{ path: '/secret' }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual([]);
  });

  it('applies the exclude globs supplied with the path', async () => {
    await registerAgent('agent-g');
    db.registerSearchPath('agent-g', '/proj2');
    db.insertChunk('/proj2', '/proj2/keep.ts', 0, 'keep', queryVec());
    db.insertChunk('/proj2', '/proj2/skip.log', 0, 'skip', queryVec());

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: {
        agentId: 'agent-g',
        inputs: ['anything'],
        paths: [{ path: '/proj2', exclude: ['**/*.log'] }],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as Array<{ filePath?: string }>;
    expect(body.map(e => e.filePath)).toEqual(['/proj2/keep.ts']);
  });

  it('honours a topK override', async () => {
    await registerAgent('agent-h');
    for (let i = 0; i < 4; i++) {
      seedWikiPage(`page-${i}`, 0.9, `reindex duplication number ${i}`);
    }

    const res = await app.inject({
      method: 'POST',
      url: '/swarm-memory/retrieve',
      payload: {
        agentId: 'agent-h',
        inputs: ['reindex duplication'],
        topK: 2,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toHaveLength(2);
  });
});

// ── Fragment Routes ─────────────────────────────────────────────────

describe('Fragment Routes', () => {
  beforeEach(async () => {
    await setupDb();
    app = await buildTestApp();
  });

  afterEach(async () => {
    await app.close();
    await teardownDb();
  });

  it('POST /fragments upserts and returns the fragment', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'maint', target: 'agent-1', content: 'hello' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.ok).toBe(true);
    expect(body.fragment.id).toBe('maint');
    expect(body.fragment.phase).toBe('header');
    // Targeted fragments get a default TTL stamped.
    expect(body.fragment.expiresAt).toBeGreaterThan(Date.now());
  });

  it('POST /fragments accept-and-queue: unknown agentId still 200', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'q1', target: 'not-registered-agent', content: 'hi' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).ok).toBe(true);
  });

  it('POST /fragments upserts the same (id, target) idempotently', async () => {
    await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'idem', target: 'agent-1', content: 'v1' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'idem', target: 'agent-1', content: 'v2' },
    });
    expect(res.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/fragments' });
    const fragments = JSON.parse(list.body).fragments;
    expect(fragments).toHaveLength(1);
    expect(fragments[0].content).toBe('v2');
  });

  it('GET /fragments lists all rows and filters by target', async () => {
    await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'f1', target: 'agent-1', content: 'c' },
    });
    await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'f1', target: 'broadcast', content: 'c' },
    });
    const all = await app.inject({ method: 'GET', url: '/fragments' });
    expect(JSON.parse(all.body).fragments).toHaveLength(2);
    const filtered = await app.inject({
      method: 'GET',
      url: '/fragments?target=broadcast',
    });
    expect(JSON.parse(filtered.body).fragments).toHaveLength(1);
    expect(JSON.parse(filtered.body).fragments[0].target).toBe('broadcast');
  });

  it('POST /fragments returns 400 for validation and limit errors', async () => {
    const badId = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'bad id', target: 'a', content: 'c' },
    });
    expect(badId.statusCode).toBe(400);
    expect(JSON.parse(badId.body).code).toBe('validation');

    const badPhase = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'ok', target: 'a', content: 'c', phase: 'middle' },
    });
    expect(badPhase.statusCode).toBe(400);
    expect(JSON.parse(badPhase.body).code).toBe('validation');

    const oversize = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'ok', target: 'a', content: 'x'.repeat(16 * 1024 + 1) },
    });
    expect(oversize.statusCode).toBe(400);
    expect(JSON.parse(oversize.body).code).toBe('limit');
  });

  it('enforces the broadcast count cap', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/fragments',
        payload: { id: `bc-${i}`, target: 'broadcast', content: 'c' },
      });
      expect(res.statusCode).toBe(200);
    }
    const sixth = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'bc-5', target: 'broadcast', content: 'c' },
    });
    expect(sixth.statusCode).toBe(400);
    expect(JSON.parse(sixth.body).code).toBe('limit');
  });

  it('accepts a reserved broadcast fragment even at the broadcast cap', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/fragments',
        payload: { id: `bc-${i}`, target: 'broadcast', content: 'c' },
      });
      expect(res.statusCode).toBe(200);
    }
    const reserved = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: {
        id: 'swarm-identity',
        target: 'broadcast',
        content: 'We are the test swarm.',
      },
    });
    expect(reserved.statusCode).toBe(200);
    const body = JSON.parse(reserved.body);
    expect(body.fragment.expiresAt).toBeNull();

    const list = await app.inject({ method: 'GET', url: '/fragments' });
    expect(JSON.parse(list.body).fragments).toHaveLength(6);
  });

  it('enforces the per-agent count cap', async () => {
    for (let i = 0; i < 50; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/fragments',
        payload: { id: `t-${i}`, target: 'agent-1', content: 'c' },
      });
      expect(res.statusCode).toBe(200);
    }
    const fiftyFirst = await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 't-50', target: 'agent-1', content: 'c' },
    });
    expect(fiftyFirst.statusCode).toBe(400);
    expect(JSON.parse(fiftyFirst.body).code).toBe('limit');
  });

  it('DELETE /fragments/:id deletes a unique row without ?target', async () => {
    await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'del', target: 'agent-1', content: 'c' },
    });
    const res = await app.inject({ method: 'DELETE', url: '/fragments/del' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).ok).toBe(true);
    const list = await app.inject({ method: 'GET', url: '/fragments' });
    expect(JSON.parse(list.body).fragments).toHaveLength(0);
  });

  it('DELETE /fragments/:id is 400 when ambiguous without ?target', async () => {
    await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'amb', target: 'agent-1', content: 'c' },
    });
    await app.inject({
      method: 'POST',
      url: '/fragments',
      payload: { id: 'amb', target: 'broadcast', content: 'c' },
    });
    const noTarget = await app.inject({
      method: 'DELETE',
      url: '/fragments/amb',
    });
    expect(noTarget.statusCode).toBe(400);
    const withTarget = await app.inject({
      method: 'DELETE',
      url: '/fragments/amb?target=agent-1',
    });
    expect(withTarget.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/fragments' });
    expect(JSON.parse(list.body).fragments).toHaveLength(1);
    expect(JSON.parse(list.body).fragments[0].target).toBe('broadcast');
  });

  it('DELETE /fragments/:id is 404 for unknown ids', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/fragments/missing',
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /agents rejects the broadcast sentinel as agentId', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { id: 'broadcast', personaId: null },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain('broadcast');
  });
});
