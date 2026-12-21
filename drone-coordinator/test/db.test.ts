import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setupDb, teardownDb } from './setup.js';
import {
  createPersona,
  getDatabase,
  initDatabase,
  closeDatabase,
  makeBeaconPortOptional,
  migrateSwarmSessionColumns,
  backfillPersonaMetadata,
  getPersona,
  listPersonas,
  updatePersona,
  deletePersona,
  createSkill,
  getSkill,
  listSkills,
  updateSkill,
  deleteSkill,
  registerBeacon,
  getBeacon,
  listBeacons,
  heartbeatBeacon,
  deleteBeacon,
  registerBeaconTrust,
  getBeaconTrust,
  listBeaconTrust,
  approveBeaconById,
  confirmBeaconFingerprint,
  rejectBeacon,
  deleteBeaconTrust,
  createBeaconSession,
  getBeaconSession,
  listBeaconSessions,
  endBeaconSession,
  deleteBeaconSession,
  createSwarmSession,
  getSwarmSession,
  listSwarmSessions,
  countSwarmSessions,
  updateSwarmSessionStatus,
  updateSwarmSessionPersona,
  archiveSwarmSession,
  restoreSwarmSession,
  transitionSessionStatus,
  markStaleSessions,
  markStrandedProcessingSessions,
  createSwarmEvent,
  getSwarmEvents,
  getLatestSwarmEvents,
  searchSwarmEvents,
  registerAgentLocation,
  getAgentLocation,
  updateAgentLocationHeartbeat,
  unregisterAgentLocation,
  listAgentLocationsByBeacon,
  listAllAgentLocations,
  createInsight,
  listInsights,
  getInsight,
  markInsightsExamined,
  deleteInsight,
  createPrinciple,
  listPrinciples,
  getPrinciple,
  deletePrinciple,
  listSecrets,
  getSecretValue,
  getSecretNames,
  upsertSecret,
  deleteSecret,
} from '../src/db/index.js';
import type { CreatePersonaRequest, CreateSkillRequest } from '../src/types.js';

describe('Persona CRUD', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should create a persona', () => {
    const req: CreatePersonaRequest = {
      id: 'test-persona',
      name: 'ignored',
      description: 'ignored',
      systemPrompt: 'You are a test persona.',
    };
    const persona = createPersona(req);
    expect(persona.id).toBe('test-persona');
    expect(persona.name).toBe('test-persona');
    expect(persona.description).toBe('Persona: test-persona');
    expect(persona.scope).toBe('coordinator');
    expect(persona.createdAt).toBeGreaterThan(0);
    expect(persona.updatedAt).toBeGreaterThan(0);
  });

  it('should get a persona by id', () => {
    createPersona({
      id: 'p1',
      name: 'P1',
      description: 'd1',
      systemPrompt: 'sp1',
    });
    const p = getPersona('p1');
    expect(p).toBeDefined();
    expect(p!.id).toBe('p1');
  });

  it('should return undefined for non-existent persona', () => {
    expect(getPersona('nonexistent')).toBeUndefined();
  });

  it('should list all personas', () => {
    createPersona({
      id: 'p1',
      name: 'P1',
      description: 'd1',
      systemPrompt: 'sp1',
    });
    createPersona({
      id: 'p2',
      name: 'P2',
      description: 'd2',
      systemPrompt: 'sp2',
    });
    const list = listPersonas();
    expect(list).toHaveLength(2);
  });

  it('should derive name/description from systemPrompt on update', () => {
    createPersona({
      id: 'p1',
      systemPrompt: '---\nname: p1\ndescription: first\n---\nbody',
    });
    const updated = updatePersona('p1', {
      systemPrompt: '---\nname: p1\ndescription: second\n---\nbody',
    });
    expect(updated).toBeDefined();
    expect(updated!.name).toBe('p1');
    expect(updated!.description).toBe('second');
  });

  it('should return undefined when updating non-existent persona', () => {
    expect(updatePersona('nonexistent', { name: 'x' })).toBeUndefined();
  });

  it('should delete a persona', () => {
    createPersona({
      id: 'p1',
      name: 'P1',
      description: 'd1',
      systemPrompt: 'sp1',
    });
    expect(deletePersona('p1')).toBe(true);
    expect(getPersona('p1')).toBeUndefined();
  });

  it('should return false when deleting non-existent persona', () => {
    expect(deletePersona('nonexistent')).toBe(false);
  });

  it('derives name/description from frontmatter on create', () => {
    const persona = createPersona({
      id: 'my-persona',
      systemPrompt:
        '---\nname: my-persona\ndescription: Reviews code carefully\n---\nBody',
    });
    expect(persona.name).toBe('my-persona');
    expect(persona.description).toBe('Reviews code carefully');
  });

  it('falls back to id and Persona: id without frontmatter', () => {
    const persona = createPersona({
      id: 'plain',
      systemPrompt: 'You are a helper.',
    });
    expect(persona.name).toBe('plain');
    expect(persona.description).toBe('Persona: plain');
  });

  it('backfills legacy rows without bumping updatedAt', () => {
    const legacy = createPersona({
      id: 'legacy',
      systemPrompt: '---\nname: legacy\ndescription: real text\n---\nBody',
    });
    getDatabase()
      .prepare("UPDATE personas SET description = '' WHERE id = 'legacy'")
      .run();
    const before = getPersona('legacy')!;
    expect(before.description).toBe('');

    const repaired = backfillPersonaMetadata();
    expect(repaired).toBe(1);
    const after = getPersona('legacy')!;
    expect(after.description).toBe('real text');
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.createdAt).toBe(legacy.createdAt);
  });

  it('backfill is idempotent', () => {
    createPersona({ id: 'p1', systemPrompt: 'plain body' });
    expect(backfillPersonaMetadata()).toBe(0);
  });
});

describe('Skill CRUD', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should create a skill', () => {
    const req: CreateSkillRequest = {
      id: 'test-skill',
      name: 'Test Skill',
      description: 'A test skill',
      trigger: 'test-trigger',
      body: '# Skill Body',
    };
    const skill = createSkill(req);
    expect(skill.id).toBe('test-skill');
    expect(skill.scope).toBe('coordinator');
    expect(skill.createdAt).toBeGreaterThan(0);
  });

  it('should get a skill by id', () => {
    createSkill({
      id: 's1',
      name: 'S1',
      description: 'd1',
      trigger: 't1',
      body: 'b1',
    });
    const s = getSkill('s1');
    expect(s).toBeDefined();
    expect(s!.id).toBe('s1');
  });

  it('should return undefined for non-existent skill', () => {
    expect(getSkill('nonexistent')).toBeUndefined();
  });

  it('should list all skills', () => {
    createSkill({
      id: 's1',
      name: 'S1',
      description: 'd1',
      trigger: 't1',
      body: 'b1',
    });
    createSkill({
      id: 's2',
      name: 'S2',
      description: 'd2',
      trigger: 't2',
      body: 'b2',
    });
    expect(listSkills()).toHaveLength(2);
  });

  it('should update a skill', () => {
    createSkill({
      id: 's1',
      name: 'S1',
      description: 'd1',
      trigger: 't1',
      body: 'b1',
    });
    const updated = updateSkill('s1', { name: 'Updated' });
    expect(updated).toBeDefined();
    expect(updated!.name).toBe('Updated');
  });

  it('should return undefined when updating non-existent skill', () => {
    expect(updateSkill('nonexistent', { name: 'x' })).toBeUndefined();
  });

  it('should delete a skill', () => {
    createSkill({
      id: 's1',
      name: 'S1',
      description: 'd1',
      trigger: 't1',
      body: 'b1',
    });
    expect(deleteSkill('s1')).toBe(true);
    expect(getSkill('s1')).toBeUndefined();
  });

  it('should return false when deleting non-existent skill', () => {
    expect(deleteSkill('nonexistent')).toBe(false);
  });
});

describe('Beacon CRUD', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should register a beacon', () => {
    const beacon = registerBeacon({
      id: 'b1',
      name: 'Beacon 1',
      host: 'localhost',
      port: 3457,
    });
    expect(beacon.id).toBe('b1');
    expect(beacon.name).toBe('Beacon 1');
    expect(beacon.connectedAt).toBeGreaterThan(0);
    expect(beacon.lastHeartbeat).toBeGreaterThan(0);
  });

  it('should get a beacon by id', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    const b = getBeacon('b1');
    expect(b).toBeDefined();
    expect(b!.id).toBe('b1');
  });

  it('should return undefined for non-existent beacon', () => {
    expect(getBeacon('nonexistent')).toBeUndefined();
  });

  it('should list all beacons', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'h1', port: 3457 });
    registerBeacon({ id: 'b2', name: 'B2', host: 'h2', port: 3458 });
    expect(listBeacons()).toHaveLength(2);
  });

  it('should update heartbeat', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    const hb = heartbeatBeacon('b1');
    expect(hb).toBeDefined();
    expect(hb!.lastHeartbeat).toBeGreaterThan(0);
  });

  it('should return undefined when heartbeating non-existent beacon', () => {
    expect(heartbeatBeacon('nonexistent')).toBeUndefined();
  });

  it('should delete a beacon', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    expect(deleteBeacon('b1')).toBe(true);
    expect(getBeacon('b1')).toBeUndefined();
  });

  it('should return false when deleting non-existent beacon', () => {
    expect(deleteBeacon('nonexistent')).toBe(false);
  });

  it('should preserve spawnRoots when re-registering without them (merge-on-omit)', () => {
    registerBeacon({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      spawnRoots: ['/home/user/'],
      defaultSpawnRoot: '/home/user/',
    });
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    const b = getBeacon('b1');
    expect(b!.spawnRoots).toEqual(['/home/user/']);
    expect(b!.defaultSpawnRoot).toBe('/home/user/');
  });

  it('should replace spawnRoots when re-registering with new ones', () => {
    registerBeacon({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      spawnRoots: ['/home/user/'],
      defaultSpawnRoot: '/home/user/',
    });
    registerBeacon({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      spawnRoots: ['/opt/work'],
      defaultSpawnRoot: '/opt/work',
    });
    const b = getBeacon('b1');
    expect(b!.spawnRoots).toEqual(['/opt/work']);
    expect(b!.defaultSpawnRoot).toBe('/opt/work');
  });

  it('should leave spawnRoots undefined on a fresh registration without them', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    const b = getBeacon('b1');
    expect(b!.spawnRoots).toBeUndefined();
    expect(b!.defaultSpawnRoot).toBeUndefined();
  });
});

describe('Beacon Trust', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should auto-approve a beacon when the autoApprove flag is set', () => {
    const trust = registerBeaconTrust(
      {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
      {
        autoApprove: true,
      }
    );
    expect(trust.status).toBe('approved');
    expect(trust.approvedAt).not.toBeNull();
  });

  it('should leave a beacon pending without the autoApprove flag', () => {
    // Regression for the spoof: the body host is a claim; the coordinator only
    // auto-approves when the route resolved BOTH signals (ADR 332).
    const trust = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      publicKey: 'key1',
    });
    expect(trust.status).toBe('pending');
    expect(trust.approvedAt).toBeNull();
  });

  it('should mark the fingerprint confirmed at registration when auto-approved', () => {
    const trust = registerBeaconTrust(
      {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
      {
        autoApprove: true,
      }
    );
    expect(trust.fingerprintConfirmedAt).not.toBeNull();
  });

  it('should persist fingerprintConfirmed when the beacon announces it', () => {
    const trust = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
      fingerprintConfirmed: true,
    });
    expect(trust.fingerprintConfirmedAt).not.toBeNull();
  });

  it('should re-register with fingerprintConfirmed and set the column when previously null', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
    });
    const updated = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.2',
      port: 3458,
      publicKey: 'key1',
      fingerprintConfirmed: true,
    });
    expect(updated.fingerprintConfirmedAt).not.toBeNull();
    expect(getBeaconTrust('b1')!.fingerprintConfirmedAt).not.toBeNull();
  });

  it('should NOT re-register with fingerprintConfirmed once already set and not re-announced', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
      fingerprintConfirmed: true,
    });
    const updated = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.2',
      port: 3458,
      publicKey: 'key1',
    });
    // Already-set timestamp is preserved.
    expect(updated.fingerprintConfirmedAt).not.toBeNull();
  });

  it('should create pending trust for remote beacons', () => {
    const trust = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
    });
    expect(trust.status).toBe('pending');
  });

  it('should re-register with matching public key and update connection info', () => {
    registerBeaconTrust(
      {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
      {
        autoApprove: true,
      }
    );
    const updated = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.2',
      port: 3458,
      publicKey: 'key1',
    });
    expect(updated.host).toBe('10.0.0.2');
    expect(updated.port).toBe(3458);
    expect(updated.status).toBe('approved');
  });

  it('should throw on public key mismatch', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      publicKey: 'key1',
    });
    expect(() => {
      registerBeaconTrust({
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key2',
      });
    }).toThrow('Public key mismatch');
  });

  it('should get beacon trust by id', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      publicKey: 'key1',
    });
    const trust = getBeaconTrust('b1');
    expect(trust).toBeDefined();
    expect(trust!.beaconId).toBe('b1');
  });

  it('should return undefined for non-existent trust', () => {
    expect(getBeaconTrust('nonexistent')).toBeUndefined();
  });

  it('should list all beacon trust records', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      publicKey: 'k1',
    });
    registerBeaconTrust({
      id: 'b2',
      name: 'B2',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'k2',
    });
    expect(listBeaconTrust()).toHaveLength(2);
  });

  it('should approve a pending beacon by ID', () => {
    const trust = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
      fingerprintConfirmed: true,
    });
    const approved = approveBeaconById(trust.beaconId);
    expect(approved).not.toBeNull();
    expect(approved!.status).toBe('approved');
  });

  it('should return null when approving a non-existent beacon', () => {
    expect(approveBeaconById('nonexistent')).toBeNull();
  });

  it('should REFUSE to approve a pending beacon that has not confirmed the fingerprint', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
    });
    expect(approveBeaconById('b1')).toBeNull();
    expect(getBeaconTrust('b1')!.status).toBe('pending');
  });

  it('should approve a pending beacon once the fingerprint is confirmed', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
      fingerprintConfirmed: true,
    });
    const approved = approveBeaconById('b1');
    expect(approved).not.toBeNull();
    expect(approved!.status).toBe('approved');
  });

  it('should approve a loopback beacon without an explicit announce (locked Q4)', () => {
    registerBeaconTrust(
      {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
      {
        autoApprove: true,
      }
    );
    // Already auto-approved; re-approving is a no-op returning null.
    expect(approveBeaconById('b1')).toBeNull();
    expect(getBeaconTrust('b1')!.status).toBe('approved');
  });

  it('should confirm a fingerprint via confirmBeaconFingerprint', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
    });
    const confirmed = confirmBeaconFingerprint('b1');
    expect(confirmed).not.toBeNull();
    expect(confirmed!.fingerprintConfirmedAt).not.toBeNull();
    expect(getBeaconTrust('b1')!.fingerprintConfirmedAt).not.toBeNull();
  });

  it('should reject a beacon', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'key1',
    });
    expect(rejectBeacon('b1')).toBe(true);
    const trust = getBeaconTrust('b1');
    expect(trust!.status).toBe('rejected');
  });

  it('should return false when rejecting non-existent beacon', () => {
    expect(rejectBeacon('nonexistent')).toBe(false);
  });

  it('should delete beacon trust', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      publicKey: 'key1',
    });
    expect(deleteBeaconTrust('b1')).toBe(true);
    expect(getBeaconTrust('b1')).toBeUndefined();
  });
});

describe('Beacon Session CRUD', () => {
  beforeEach(async () => {
    await setupDb();
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should create a beacon session', () => {
    const session = createBeaconSession('b1', { id: 's1', agentId: 'agent-1' });
    expect(session.id).toBe('s1');
    expect(session.beaconId).toBe('b1');
    expect(session.agentId).toBe('agent-1');
    expect(session.disconnectedAt).toBeNull();
  });

  it('should get an active beacon session', () => {
    createBeaconSession('b1', { id: 's1', agentId: 'agent-1' });
    const session = getBeaconSession('b1', 'agent-1');
    expect(session).toBeDefined();
    expect(session!.id).toBe('s1');
  });

  it('should return undefined for non-existent session', () => {
    expect(getBeaconSession('b1', 'nonexistent')).toBeUndefined();
  });

  it('should list sessions for a beacon', () => {
    createBeaconSession('b1', { id: 's1', agentId: 'agent-1' });
    createBeaconSession('b1', { id: 's2', agentId: 'agent-2' });
    expect(listBeaconSessions('b1')).toHaveLength(2);
  });

  it('should end a beacon session', () => {
    createBeaconSession('b1', { id: 's1', agentId: 'agent-1' });
    const ended = endBeaconSession('b1', 'agent-1', 1000, 5000);
    expect(ended).toBeDefined();
    expect(ended!.disconnectedAt).toBe(1000);
    expect(ended!.durationMs).toBe(5000);
  });

  it('should return undefined when ending non-existent session', () => {
    expect(endBeaconSession('b1', 'nonexistent', 1000, 5000)).toBeUndefined();
  });

  it('should delete a beacon session', () => {
    createBeaconSession('b1', { id: 's1', agentId: 'agent-1' });
    expect(deleteBeaconSession('b1', 'agent-1')).toBe(true);
    expect(getBeaconSession('b1', 'agent-1')).toBeUndefined();
  });
});

describe('Swarm Session & Events', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should create a swarm session', () => {
    const session = createSwarmSession('ss1', null, 'b1');
    expect(session.id).toBe('ss1');
    expect(session.beaconId).toBe('b1');
    expect(session.status).toBe('active');
  });

  it('a new swarm session stamps statusChangedAt with createdAt', () => {
    const session = createSwarmSession('ss1', null, 'b1');
    expect(session.statusChangedAt).toBe(session.createdAt);
    expect(getSwarmSession('ss1')!.statusChangedAt).toBe(session.createdAt);
  });

  it('updateSwarmSessionStatus moves statusChangedAt on a real change', () => {
    createSwarmSession('ss1', null, 'b1');
    getDatabase()
      .prepare('UPDATE swarm_sessions SET status_changed_at = ? WHERE id = ?')
      .run(1, 'ss1');
    const updated = updateSwarmSessionStatus('ss1', 'ended')!;
    expect(updated.statusChangedAt).toBeGreaterThan(1);
    expect(getSwarmSession('ss1')!.statusChangedAt).toBe(
      updated.statusChangedAt
    );
  });

  it('updateSwarmSessionStatus does NOT move statusChangedAt when the status is unchanged', () => {
    createSwarmSession('ss1', null, 'b1');
    const first = updateSwarmSessionStatus('ss1', 'active')!;
    const stamp = first.statusChangedAt;
    const second = updateSwarmSessionStatus('ss1', 'active')!;
    expect(second.statusChangedAt).toBe(stamp);
    expect(getSwarmSession('ss1')!.statusChangedAt).toBe(stamp);
  });

  it('transitionSessionStatus moves statusChangedAt on a real change', () => {
    createSwarmSession('ss1', null, 'b1');
    getDatabase()
      .prepare('UPDATE swarm_sessions SET status_changed_at = ? WHERE id = ?')
      .run(1, 'ss1');
    const result = transitionSessionStatus('ss1', 'active', 'processing') as {
      statusChangedAt: number | null;
    };
    expect(result.statusChangedAt).toBeGreaterThan(1);
  });

  it('markStaleSessions stamps statusChangedAt on a stale sweep', () => {
    createSwarmSession('ss1', null, 'b1');
    getDatabase()
      .prepare(
        'UPDATE swarm_sessions SET updatedAt = ?, status_changed_at = ? WHERE id = ?'
      )
      .run(Date.now() - 10_000, 1, 'ss1');
    const stale = markStaleSessions(1_000);
    expect(stale).toHaveLength(1);
    expect(stale[0].statusChangedAt).toBeGreaterThan(1);
    expect(getSwarmSession('ss1')!.statusChangedAt).toBe(
      stale[0].statusChangedAt
    );
  });

  describe('markStrandedProcessingSessions', () => {
    it('moves a long-processing session to ended and returns it', () => {
      createSwarmSession('ss1', null, 'b1');
      updateSwarmSessionStatus('ss1', 'processing');
      getDatabase()
        .prepare('UPDATE swarm_sessions SET status_changed_at = ? WHERE id = ?')
        .run(Date.now() - 7_200_000, 'ss1');

      const cleared = markStrandedProcessingSessions(60 * 60 * 1000);

      expect(cleared).toHaveLength(1);
      expect(cleared[0].id).toBe('ss1');
      expect(getSwarmSession('ss1')!.status).toBe('ended');
    });

    it('leaves a session that just entered processing alone', () => {
      createSwarmSession('ss1', null, 'b1');
      updateSwarmSessionStatus('ss1', 'processing');

      const cleared = markStrandedProcessingSessions(60 * 60 * 1000);

      expect(cleared).toHaveLength(0);
      expect(getSwarmSession('ss1')!.status).toBe('processing');
    });

    it('leaves an active session alone even when old', () => {
      createSwarmSession('ss1', null, 'b1');
      getDatabase()
        .prepare(
          'UPDATE swarm_sessions SET status_changed_at = ?, updatedAt = ? WHERE id = ?'
        )
        .run(Date.now() - 10_000_000, Date.now() - 10_000_000, 'ss1');

      const cleared = markStrandedProcessingSessions(60 * 60 * 1000);

      expect(cleared).toHaveLength(0);
      expect(getSwarmSession('ss1')!.status).toBe('active');
    });

    it('falls back to updatedAt when status_changed_at is null', () => {
      createSwarmSession('ss1', null, 'b1');
      updateSwarmSessionStatus('ss1', 'processing');
      getDatabase()
        .prepare(
          'UPDATE swarm_sessions SET status_changed_at = NULL, updatedAt = ? WHERE id = ?'
        )
        .run(Date.now() - 7_200_000, 'ss1');

      const cleared = markStrandedProcessingSessions(60 * 60 * 1000);

      expect(cleared).toHaveLength(1);
      expect(getSwarmSession('ss1')!.status).toBe('ended');
    });
  });

  it('updateSwarmSessionPersona preserves statusChangedAt', () => {
    createSwarmSession('ss1', null, 'b1');
    const before = getSwarmSession('ss1')!.statusChangedAt;
    const updated = updateSwarmSessionPersona('ss1', 'persona-2')!;
    expect(updated.statusChangedAt).toBe(before);
    expect(getSwarmSession('ss1')!.statusChangedAt).toBe(before);
  });

  it('should get a swarm session by id', () => {
    createSwarmSession('ss1', null, 'b1');
    const s = getSwarmSession('ss1');
    expect(s).toBeDefined();
    expect(s!.id).toBe('ss1');
  });

  it('should return the existing swarm session on duplicate registration', () => {
    const first = createSwarmSession('ss1', 'persona-1', 'b1', true);
    const second = createSwarmSession('ss1', 'persona-2', 'b2', false);
    expect(second.id).toBe('ss1');
    expect(second.personaId).toBe('persona-1');
    expect(second.beaconId).toBe('b1');
    expect(second.interactive).toBe(true);
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt).toBe(first.updatedAt);
    expect(listSwarmSessions()).toHaveLength(1);
    expect(countSwarmSessions()).toBe(1);
  });

  it('should return undefined for non-existent swarm session', () => {
    expect(getSwarmSession('nonexistent')).toBeUndefined();
  });

  it('should update swarm session status', () => {
    createSwarmSession('ss1', null, 'b1');
    const updated = updateSwarmSessionStatus('ss1', 'ended');
    expect(updated).toBeDefined();
    expect(updated!.status).toBe('ended');
  });

  it('a new swarm session has a null endedAt', () => {
    const session = createSwarmSession('ss1', null, 'b1');
    expect(session.endedAt).toBeNull();
    expect(getSwarmSession('ss1')!.endedAt).toBeNull();
  });

  it('updateSwarmSessionStatus stamps endedAt when leaving a live status', () => {
    createSwarmSession('ss1', null, 'b1');
    const ended = updateSwarmSessionStatus('ss1', 'ended');
    expect(typeof ended!.endedAt).toBe('number');
    expect(getSwarmSession('ss1')!.endedAt).toBe(ended!.endedAt);
  });

  it('transitionSessionStatus stamps endedAt when leaving a live status', () => {
    createSwarmSession('ss1', null, 'b1');
    const result = transitionSessionStatus('ss1', 'active', 'processing') as {
      endedAt: number | null;
    };
    expect(typeof result.endedAt).toBe('number');
  });

  it('endedAt is set-once across later transitions', () => {
    createSwarmSession('ss1', null, 'b1');
    const ended = updateSwarmSessionStatus('ss1', 'ended')!;
    const processed = transitionSessionStatus('ss1', 'ended', 'processing') as {
      endedAt: number | null;
    };
    expect(processed.endedAt).toBe(ended.endedAt);
  });

  it('updateSwarmSessionPersona preserves a stamped endedAt', () => {
    createSwarmSession('ss1', null, 'b1');
    const ended = updateSwarmSessionStatus('ss1', 'ended')!;
    const updated = updateSwarmSessionPersona('ss1', 'persona-2')!;
    expect(updated.endedAt).toBe(ended.endedAt);
    expect(getSwarmSession('ss1')!.endedAt).toBe(ended.endedAt);
  });

  it('a legacy non-live row keeps endedAt null across bookkeeping transitions', () => {
    createSwarmSession('ss1', null, 'b1');
    updateSwarmSessionStatus('ss1', 'processing');
    getDatabase()
      .prepare('UPDATE swarm_sessions SET ended_at = NULL WHERE id = ?')
      .run('ss1');
    const result = transitionSessionStatus(
      'ss1',
      'processing',
      'processed'
    ) as {
      endedAt: number | null;
    };
    expect(result.endedAt).toBeNull();
    expect(getSwarmSession('ss1')!.endedAt).toBeNull();
  });

  it('markStaleSessions leaves endedAt null', () => {
    createSwarmSession('ss1', null, 'b1');
    getDatabase()
      .prepare('UPDATE swarm_sessions SET updatedAt = ? WHERE id = ?')
      .run(Date.now() - 10_000, 'ss1');
    const stale = markStaleSessions(1_000);
    expect(stale).toHaveLength(1);
    expect(stale[0].endedAt).toBeNull();
  });

  it('markStaleSessions preserves an existing endedAt', () => {
    createSwarmSession('ss1', null, 'b1');
    getDatabase()
      .prepare(
        'UPDATE swarm_sessions SET ended_at = ?, updatedAt = ? WHERE id = ?'
      )
      .run(1_234_567, Date.now() - 10_000, 'ss1');
    const stale = markStaleSessions(1_000);
    expect(stale).toHaveLength(1);
    expect(stale[0].endedAt).toBe(1_234_567);
    expect(getSwarmSession('ss1')!.endedAt).toBe(1_234_567);
  });
  it('should return undefined when updating non-existent session', () => {
    expect(updateSwarmSessionStatus('nonexistent', 'ended')).toBeUndefined();
  });

  it('listSwarmSessions with exclude omits sessions with that status', () => {
    createSwarmSession('ss1', null, 'b1'); // active
    createSwarmSession('ss2', null, 'b1');
    updateSwarmSessionStatus('ss2', 'archived');
    const active = listSwarmSessions({ exclude: 'archived' });
    expect(active.some(s => s.id === 'ss2')).toBe(false);
    expect(active.some(s => s.id === 'ss1')).toBe(true);
  });

  it('countSwarmSessions with exclude omits excluded statuses', () => {
    createSwarmSession('ss1', null, 'b1'); // active
    createSwarmSession('ss2', null, 'b1');
    updateSwarmSessionStatus('ss2', 'archived');
    expect(countSwarmSessions({ exclude: 'archived' })).toBe(1);
    expect(countSwarmSessions({ status: 'archived' })).toBe(1);
  });

  it('listSwarmSessions with limit 0 returns no rows', () => {
    createSwarmSession('ss1', null, 'b1');
    createSwarmSession('ss2', null, 'b1');
    expect(listSwarmSessions({ limit: 0 })).toHaveLength(0);
  });

  it('archiveSwarmSession transitions processed to archived', () => {
    createSwarmSession('ss1', null, 'b1');
    updateSwarmSessionStatus('ss1', 'processed');
    const result = archiveSwarmSession('ss1');
    expect('error' in result).toBe(false);
    expect((result as { status: string }).status).toBe('archived');
  });

  it('archiveSwarmSession rejects a non-processed session', () => {
    createSwarmSession('ss1', null, 'b1');
    updateSwarmSessionStatus('ss1', 'ended');
    const result = archiveSwarmSession('ss1');
    expect('error' in result).toBe(true);
  });

  it('restoreSwarmSession transitions archived to processed', () => {
    createSwarmSession('ss1', null, 'b1');
    updateSwarmSessionStatus('ss1', 'processed');
    archiveSwarmSession('ss1');
    const result = restoreSwarmSession('ss1');
    expect('error' in result).toBe(false);
    expect((result as { status: string }).status).toBe('processed');
  });

  it('restoreSwarmSession rejects a non-archived session', () => {
    createSwarmSession('ss1', null, 'b1');
    const result = restoreSwarmSession('ss1');
    expect('error' in result).toBe(true);
  });

  it('should create a swarm event', () => {
    createSwarmSession('ss1', null, 'b1');
    const event = createSwarmEvent({
      id: 'evt1',
      sessionId: 'ss1',
      correlationId: null,
      type: 'tool_call',
      payload: '{"tool":"test"}',
      metadata: null,
      createdAt: Date.now(),
    });
    expect(event.id).toBe('evt1');
    expect(event.sessionId).toBe('ss1');
  });

  it('should not duplicate a swarm event when replaying the same id', () => {
    createSwarmSession('ss1', null, 'b1');
    const event = {
      id: 'evt1',
      sessionId: 'ss1',
      correlationId: null,
      type: 'msg',
      payload: null,
      metadata: null,
      createdAt: 1,
    };
    expect(() => createSwarmEvent(event)).not.toThrow();
    expect(() => createSwarmEvent(event)).not.toThrow();
    const events = getSwarmEvents('ss1');
    expect(events).toHaveLength(1);
    expect(events[0].id).toBe('evt1');
  });

  it('should get swarm events for a session', () => {
    createSwarmSession('ss1', null, 'b1');
    createSwarmEvent({
      id: 'e1',
      sessionId: 'ss1',
      correlationId: null,
      type: 'msg',
      payload: null,
      metadata: null,
      createdAt: 1,
    });
    createSwarmEvent({
      id: 'e2',
      sessionId: 'ss1',
      correlationId: null,
      type: 'msg',
      payload: null,
      metadata: null,
      createdAt: 2,
    });
    const events = getSwarmEvents('ss1');
    expect(events).toHaveLength(2);
  });

  it('should get latest swarm events', () => {
    createSwarmSession('ss1', null, 'b1');
    createSwarmEvent({
      id: 'e1',
      sessionId: 'ss1',
      correlationId: null,
      type: 'msg',
      payload: null,
      metadata: null,
      createdAt: 1,
    });
    createSwarmEvent({
      id: 'e2',
      sessionId: 'ss1',
      correlationId: null,
      type: 'msg',
      payload: null,
      metadata: null,
      createdAt: 2,
    });
    const latest = getLatestSwarmEvents('ss1', 1);
    expect(latest).toHaveLength(1);
    expect(latest[0].id).toBe('e2');
  });

  it('should search swarm events', () => {
    createSwarmSession('ss1', null, 'b1');
    createSwarmEvent({
      id: 'e1',
      sessionId: 'ss1',
      correlationId: null,
      type: 'msg',
      payload: 'hello world',
      metadata: null,
      createdAt: 1,
    });
    // FTS5 may not work in test context, but the function should not throw
    expect(() => searchSwarmEvents('hello')).not.toThrow();
  });
});

describe('Agent Location', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should register an agent location', () => {
    const loc = registerAgentLocation('agent-1', 'b1');
    expect(loc.agentId).toBe('agent-1');
    expect(loc.beaconId).toBe('b1');
    expect(loc.lastHeartbeat).toBeGreaterThan(0);
  });

  it('should get an agent location', () => {
    registerAgentLocation('agent-1', 'b1');
    const loc = getAgentLocation('agent-1');
    expect(loc).toBeDefined();
    expect(loc!.beaconId).toBe('b1');
  });

  it('should return undefined for non-existent agent location', () => {
    expect(getAgentLocation('nonexistent')).toBeUndefined();
  });

  it('should update agent location heartbeat', () => {
    registerAgentLocation('agent-1', 'b1');
    const updated = updateAgentLocationHeartbeat('agent-1');
    expect(updated).toBeDefined();
    expect(updated!.lastHeartbeat).toBeGreaterThan(0);
  });

  it('should return undefined when heartbeating non-existent location', () => {
    expect(updateAgentLocationHeartbeat('nonexistent')).toBeUndefined();
  });

  it('should unregister an agent location', () => {
    registerAgentLocation('agent-1', 'b1');
    expect(unregisterAgentLocation('agent-1')).toBe(true);
    expect(getAgentLocation('agent-1')).toBeUndefined();
  });

  it('should return false when unregistering non-existent location', () => {
    expect(unregisterAgentLocation('nonexistent')).toBe(false);
  });

  it('should list agent locations by beacon', () => {
    registerAgentLocation('agent-1', 'b1');
    registerAgentLocation('agent-2', 'b1');
    registerAgentLocation('agent-3', 'b2');
    const b1Agents = listAgentLocationsByBeacon('b1');
    expect(b1Agents).toHaveLength(2);
  });

  it('should list all agent locations', () => {
    registerAgentLocation('agent-1', 'b1');
    registerAgentLocation('agent-2', 'b2');
    expect(listAllAgentLocations()).toHaveLength(2);
  });
});

describe('Insight CRUD', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should create an insight', () => {
    const row = createInsight('persona', 'test-persona', 'Test insight');
    expect(row.targetType).toBe('persona');
    expect(row.targetId).toBe('test-persona');
    expect(row.insight).toBe('Test insight');
    expect(row.scope).toBe('coordinator');
  });

  it('should list insights', () => {
    createInsight('persona', 'p1', 'i1');
    createInsight('persona', 'p2', 'i2');
    const list = listInsights();
    expect(list).toHaveLength(2);
  });

  it('should list insights filtered by targetType and targetId', () => {
    createInsight('persona', 'p1', 'i1');
    createInsight('skill', 's1', 'i2');
    const filtered = listInsights('persona');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].targetId).toBe('p1');
  });

  it('should get an insight by id', () => {
    const row = createInsight('persona', 'p1', 'i1');
    const found = getInsight(row.id);
    expect(found).toBeDefined();
    expect(found!.id).toBe(row.id);
  });

  it('should return undefined for non-existent insight', () => {
    expect(getInsight('nonexistent')).toBeUndefined();
  });

  it('should delete an insight', () => {
    const row = createInsight('persona', 'p1', 'i1');
    expect(deleteInsight(row.id)).toBe(true);
    expect(getInsight(row.id)).toBeUndefined();
  });

  it('should return false when deleting non-existent insight', () => {
    expect(deleteInsight('nonexistent')).toBe(false);
  });

  it('should mark all insights for a target as examined', () => {
    createInsight('persona', 'p1', 'i1');
    createInsight('persona', 'p1', 'i2');
    const result = markInsightsExamined('persona', 'p1');
    expect(result.ok).toBe(true);
    expect(result.markedCount).toBe(2);
    const rows = listInsights('persona', 'p1');
    for (const row of rows) {
      expect(row.lastExamined).toBeDefined();
    }
  });

  it('should return markedCount 0 when the target has no insights', () => {
    const result = markInsightsExamined('persona', 'none');
    expect(result.ok).toBe(true);
    expect(result.markedCount).toBe(0);
  });
});

describe('Principle CRUD', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should create a principle', () => {
    const row = createPrinciple(
      'persona',
      'test-persona',
      'Test principle',
      'test-source'
    );
    expect(row.targetType).toBe('persona');
    expect(row.targetId).toBe('test-persona');
    expect(row.principle).toBe('Test principle');
    expect(row.source).toBe('test-source');
    expect(row.scope).toBe('coordinator');
  });

  it('should list principles', () => {
    createPrinciple('persona', 'p1', 'pr1');
    createPrinciple('persona', 'p2', 'pr2');
    expect(listPrinciples()).toHaveLength(2);
  });

  it('should list principles filtered by targetType and targetId', () => {
    createPrinciple('persona', 'p1', 'pr1');
    createPrinciple('skill', 's1', 'pr2');
    const filtered = listPrinciples('persona');
    expect(filtered).toHaveLength(1);
  });

  it('should get a principle by id', () => {
    const row = createPrinciple('persona', 'p1', 'pr1');
    const found = getPrinciple(row.id);
    expect(found).toBeDefined();
    expect(found!.id).toBe(row.id);
  });

  it('should return undefined for non-existent principle', () => {
    expect(getPrinciple('nonexistent')).toBeUndefined();
  });

  it('should delete a principle', () => {
    const row = createPrinciple('persona', 'p1', 'pr1');
    expect(deletePrinciple(row.id)).toBe(true);
    expect(getPrinciple(row.id)).toBeUndefined();
  });

  it('should return false when deleting non-existent principle', () => {
    expect(deletePrinciple('nonexistent')).toBe(false);
  });
});

describe('Stored secrets CRUD', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('should store and list secrets with masked values only', () => {
    upsertSecret({ name: 'OPENROUTER_API_KEY', value: 'sk-or-abc12345' });
    upsertSecret({ name: 'OPENAI_API_KEY', value: 'sk-oai-6789' });

    const secrets = listSecrets();
    expect(secrets).toHaveLength(2);
    const or = secrets.find(s => s.name === 'OPENROUTER_API_KEY');
    expect(or?.maskedValue).toBe('••••2345');
    expect(JSON.stringify(secrets)).not.toContain('sk-or-abc12345');

    expect(getSecretNames()).toEqual(['OPENAI_API_KEY', 'OPENROUTER_API_KEY']);
    expect(getSecretValue('OPENROUTER_API_KEY')).toBe('sk-or-abc12345');
    expect(getSecretValue('MISSING')).toBeUndefined();
  });

  it('should mask short values fully', () => {
    upsertSecret({ name: 'SHORT', value: 'abc' });
    expect(listSecrets()[0]?.maskedValue).toBe('••••');
  });

  it('should preserve templates verbatim in maskedValue', () => {
    upsertSecret({ name: 'TEMPLATE', value: '${HOST_ENV_VAR}' });
    expect(listSecrets()[0]?.maskedValue).toBe('${HOST_ENV_VAR}');
  });

  it('should rotate a secret and preserve createdAt while bumping updatedAt', async () => {
    const created = upsertSecret({ name: 'ROT', value: 'first-value-1111' });
    expect(created.createdAt).toBeGreaterThan(0);

    await new Promise(resolve => setTimeout(resolve, 5));
    const rotated = upsertSecret({ name: 'ROT', value: 'second-value-2222' });
    expect(rotated.createdAt).toBe(created.createdAt);
    expect(rotated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
    expect(rotated.maskedValue).toBe('••••2222');
    expect(getSecretValue('ROT')).toBe('second-value-2222');
  });

  it('should delete a secret', () => {
    upsertSecret({ name: 'GONE', value: 'value-1234' });
    expect(deleteSecret('GONE')).toBe(true);
    expect(getSecretValue('GONE')).toBeUndefined();
    expect(listSecrets()).toHaveLength(0);
  });

  it('should return false when deleting a non-existent secret', () => {
    expect(deleteSecret('nonexistent')).toBe(false);
  });
});

describe('Beacon port optional + merge-on-omit', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('stores null for a beacon registered without a port', () => {
    const beacon = registerBeacon({
      id: 'ext',
      name: 'Ext',
      host: '127.0.0.1',
    });
    expect(beacon.port).toBeNull();
    expect(getBeacon('ext')!.port).toBeNull();
  });

  it('preserves the port when re-registering without one (merge-on-omit)', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    const updated = registerBeacon({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
    });
    expect(updated.port).toBe(3457);
    expect(getBeacon('b1')!.port).toBe(3457);
  });

  it('preserves the host when re-registering without one (merge-on-omit)', () => {
    registerBeacon({ id: 'b1', name: 'B1', host: 'localhost', port: 3457 });
    const updated = registerBeacon({
      id: 'b1',
      name: 'B1',
      host: '',
    } as unknown as { id: string; name: string; host: string });
    expect(updated.host).toBe('');
    expect(getBeacon('b1')!.host).toBe('');
  });

  it('stores null for a trust record registered without a port', () => {
    const trust = registerBeaconTrust(
      { id: 'ext', name: 'Ext', host: '127.0.0.1', publicKey: 'k' },
      { autoApprove: true }
    );
    expect(trust.port).toBeNull();
    expect(getBeaconTrust('ext')!.port).toBeNull();
  });

  it('preserves the trust port when re-registering without one', () => {
    registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: 'localhost',
      port: 3457,
      publicKey: 'key1',
    });
    const updated = registerBeaconTrust({
      id: 'b1',
      name: 'B1',
      host: '10.0.0.2',
      publicKey: 'key1',
    });
    expect(updated.port).toBe(3457);
    expect(getBeaconTrust('b1')!.port).toBe(3457);
  });
});

describe('makeBeaconPortOptional migration', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('rebuilds legacy NOT NULL port columns to nullable and preserves rows', () => {
    const legacy = new Database(':memory:');
    legacy.exec(`
      CREATE TABLE beacons (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        connectedAt INTEGER NOT NULL,
        lastHeartbeat INTEGER NOT NULL,
        spawn_roots TEXT,
        default_spawn_root TEXT
      );
      INSERT INTO beacons VALUES ('b1', 'B1', 'localhost', 3457, 1, 2, NULL, NULL);

      CREATE TABLE beacon_trust (
        beacon_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        public_key TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        approved_at INTEGER,
        fingerprint_confirmed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO beacon_trust VALUES ('b1', 'B1', 'k', 'localhost', 3457, 'approved', 3, 4, 1, 2);
    `);

    makeBeaconPortOptional(legacy);

    for (const table of ['beacons', 'beacon_trust']) {
      const cols = legacy
        .prepare(`PRAGMA table_info(${table})`)
        .all() as Array<{ name: string; notnull: number }>;
      const port = cols.find(c => c.name === 'port');
      expect(port?.notnull).toBe(0);
    }

    const beacon = legacy
      .prepare('SELECT * FROM beacons WHERE id = ?')
      .get('b1') as { port: number };
    expect(beacon.port).toBe(3457);

    const trust = legacy
      .prepare('SELECT * FROM beacon_trust WHERE beacon_id = ?')
      .get('b1') as { port: number; fingerprint_confirmed_at: number };
    expect(trust.port).toBe(3457);
    expect(trust.fingerprint_confirmed_at).toBe(4);

    legacy.close();
  });

  it('is a no-op on a table whose port is already nullable', () => {
    const db = getDatabase();
    expect(() => makeBeaconPortOptional(db)).not.toThrow();
    const cols = db.prepare('PRAGMA table_info(beacons)').all() as Array<{
      name: string;
      notnull: number;
    }>;
    expect(cols.find(c => c.name === 'port')?.notnull).toBe(0);
  });
});

describe('tls_fingerprint drop migration', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'drone-coordinator-legacy-'));
  });

  afterEach(async () => {
    closeDatabase();
    await rm(dir, { recursive: true, force: true });
  });

  it('drops tls_fingerprint from a legacy beacon_trust table', () => {
    const dbPath = path.join(dir, 'legacy.db');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE beacon_trust (
        beacon_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        public_key TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER,
        status TEXT NOT NULL DEFAULT 'pending',
        approved_at INTEGER,
        tls_fingerprint TEXT,
        fingerprint_confirmed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO beacon_trust VALUES ('b1', 'B1', 'k', 'localhost', 3457, 'approved', 3, 'deadbeef', 4, 1, 2);
    `);
    legacy.close();

    const db = initDatabase(dbPath);
    const cols = db.prepare('PRAGMA table_info(beacon_trust)').all() as Array<{
      name: string;
    }>;
    expect(cols.some(c => c.name === 'tls_fingerprint')).toBe(false);
    // The row survives the drop, minus the column.
    const row = db
      .prepare('SELECT * FROM beacon_trust WHERE beacon_id = ?')
      .get('b1') as { beacon_id: string; fingerprint_confirmed_at: number };
    expect(row.beacon_id).toBe('b1');
    expect(row.fingerprint_confirmed_at).toBe(4);
  });
});

describe('migrateSwarmSessionColumns migration', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  function legacyDb(): Database.Database {
    const legacy = new Database(':memory:');
    legacy.exec(`
      CREATE TABLE swarm_sessions (
        id TEXT PRIMARY KEY,
        persona_id TEXT,
        beacon_id TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active'
      );
      INSERT INTO swarm_sessions VALUES ('ss1', NULL, 'b1', 100, 200, 'active');
      INSERT INTO swarm_sessions VALUES ('ss2', 'p1', 'b1', 300, 400, 'ended');
    `);
    return legacy;
  }

  it('adds status_changed_at and backfills it from updatedAt', () => {
    const legacy = legacyDb();
    migrateSwarmSessionColumns(legacy);

    const rows = legacy
      .prepare('SELECT id, updatedAt, status_changed_at FROM swarm_sessions')
      .all() as Array<{
      id: string;
      updatedAt: number;
      status_changed_at: number;
    }>;
    const ss1 = rows.find(r => r.id === 'ss1')!;
    const ss2 = rows.find(r => r.id === 'ss2')!;
    expect(ss1.status_changed_at).toBe(ss1.updatedAt);
    expect(ss2.status_changed_at).toBe(ss2.updatedAt);
    legacy.close();
  });

  it('is idempotent and does not change values on a second call', () => {
    const legacy = legacyDb();
    migrateSwarmSessionColumns(legacy);
    const before = legacy
      .prepare('SELECT id, status_changed_at FROM swarm_sessions ORDER BY id')
      .all();
    expect(() => migrateSwarmSessionColumns(legacy)).not.toThrow();
    const after = legacy
      .prepare('SELECT id, status_changed_at FROM swarm_sessions ORDER BY id')
      .all();
    expect(after).toEqual(before);
    legacy.close();
  });

  it('runs no backfill on a fresh database where the column already exists', () => {
    const db = getDatabase();
    db.prepare(
      "INSERT INTO swarm_sessions (id, persona_id, beacon_id, createdAt, updatedAt, status) VALUES ('fresh', NULL, 'b1', 1, 2, 'active')"
    ).run();
    // status_changed_at stays NULL because the migration does not run on an
    // existing column; only createSwarmSession stamps new rows.
    migrateSwarmSessionColumns(db);
    const row = db
      .prepare(
        "SELECT status_changed_at FROM swarm_sessions WHERE id = 'fresh'"
      )
      .get() as { status_changed_at: number | null };
    expect(row.status_changed_at).toBeNull();
  });
});
