import type { FastifyInstance } from 'fastify';
import { logger } from '../logger.js';
import { runSessionEndHook } from '../session-end.js';
import { publishMutationEvent } from '../ws-pubsub.js';
import {
  isLargePayload,
  storeLargePayload,
  retrieveLargePayload,
} from '../storage.js';
import { buildSessionTranscript } from '../transcript.js';
import * as db from '../db/index.js';
import { sendBeaconCommand, broadcastBeaconEvent } from '../beacon-ws.js';
import type { DroneSessionSnapshot } from 'drone-core';
import {
  toChatFeedItem,
  isNoiseEvent,
  type ChatFeedItem,
} from '../chat-feed.js';

function isBlobRef(payload: string | null): boolean {
  return payload !== null && payload.startsWith('blob:');
}

let deprecationWarned = false;

function markDeprecated(
  reply: { header: (name: string, value: string) => unknown },
  route: string
): void {
  reply.header('Deprecation', 'true');
  reply.header('Sunset', 'Wed, 01 Jul 2026 00:00:00 GMT');
  if (!deprecationWarned) {
    deprecationWarned = true;
    logger.warn(`${route} is deprecated — use GET /api/sessions/:id/chat`);
  }
}

function resolveSessionExclude(query: {
  status?: string;
  exclude?: string;
  includeArchived?: string;
}): string | undefined {
  if (query.exclude) return query.exclude;
  if (query.status) return undefined;
  if (query.includeArchived) return undefined;
  return 'archived';
}

export default function swarmRoutes(app: FastifyInstance) {
  // === Swarm Session Routes ===

  // Inject a synthetic user turn into a live interactive session. The
  // coordinator looks up the session's beacon and pushes a deliverUserMessage
  // command down the reverse channel; the beacon forwards it to the agent as
  // a `userMessage` WS message, which the agent's swarm plugin turns into a
  // real conversation turn.
  app.post<{
    Params: { id: string };
    Body: { content: string; steer?: boolean };
  }>('/sessions/:id/message', async (request, reply) => {
    const { content, steer } = request.body;
    if (typeof content !== 'string' || !content.trim()) {
      return reply.code(400).send({ error: 'content is required' });
    }
    const session = db.getSwarmSession(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    const beacon = db.getBeacon(session.beaconId);
    if (!beacon) {
      return reply
        .code(503)
        .send({ error: 'Target beacon not found', code: 'BEACON_NOT_FOUND' });
    }
    try {
      const res = await sendBeaconCommand(
        session.beaconId,
        'deliverUserMessage',
        {
          toAgentId: session.id,
          content,
          steer: steer === true,
        }
      );
      if (!res.ok) {
        return reply.code(502).send({
          error: 'Failed to deliver message to target beacon',
          details:
            res.body && typeof res.body === 'object' && 'error' in res.body
              ? (res.body as { error: string }).error
              : 'Unknown beacon error',
        });
      }
      return { success: true, delivered: true };
    } catch (err) {
      return reply.code(503).send({
        error: 'Target beacon unavailable',
        details: err instanceof Error ? err.message : 'Unknown error',
        code: 'BEACON_UNAVAILABLE',
      });
    }
  });

  app.post<{
    Body: {
      id: string;
      personaId?: string;
      beaconId: string;
      interactive?: boolean;
      snapshot?: DroneSessionSnapshot;
    };
  }>('/sync/sessions/register', async (request, reply) => {
    const { id, personaId, beaconId, interactive, snapshot } = request.body;
    if (!id || !beaconId) {
      return reply.code(400).send({ error: 'id and beaconId are required' });
    }
    const session = db.createSwarmSession(
      id,
      personaId ?? null,
      beaconId,
      interactive === true,
      snapshot ?? null
    );
    publishMutationEvent({
      sessionId: id,
      eventType: 'session.created',
      payload: {
        sessionId: id,
        personaId,
        beaconId,
        status: 'active',
        interactive: interactive === true,
      },
    });
    // Notify every node (extensions + plain beacons) of the new session.
    if (snapshot) {
      broadcastBeaconEvent({
        type: 'event',
        event: 'sessionStarted',
        session: snapshot,
      });
    }
    return reply.code(201).send(session);
  });
  app.post<{
    Querystring: { thresholdMs?: string };
  }>('/sessions/mark-stale', async (request, reply) => {
    const thresholdMs = request.query.thresholdMs
      ? Number(request.query.thresholdMs)
      : 24 * 60 * 60 * 1000; // default 24 hours
    const updated = db.markStaleSessions(thresholdMs);
    return reply.send({ count: updated.length, sessions: updated });
  });

  app.delete<{ Params: { id: string } }>(
    '/sync/sessions/:id',
    async (request, reply) => {
      const session = db.updateSwarmSessionStatus(request.params.id, 'ended');
      if (!session) {
        return reply.code(404).send({ error: 'Swarm session not found' });
      }
      publishMutationEvent({
        sessionId: request.params.id,
        eventType: 'session.ended',
        payload: { sessionId: request.params.id, status: 'ended' },
      });
      // Notify every node that the session ended so extensions can drop
      // per-session state (fragments, reminders, tool selections).
      broadcastBeaconEvent({
        type: 'event',
        event: 'sessionEnded',
        session: {
          sessionId: request.params.id,
          extensionHint: session.sessionSnapshot?.extensionHint,
        },
      });
      // Fire the configured session-end hook after the session is marked
      // ended and published; failures are contained and non-blocking.
      void runSessionEndHook(request.params.id).catch(err => {
        logger.warn(
          `Session-end hook error for session ${request.params.id}: ${err}`
        );
      });
      return session;
    }
  );

  app.post<{
    Body: {
      events: Array<{
        id: string;
        sessionId: string;
        correlationId?: string;
        type: string;
        payload?: string;
        metadata?: string;
        createdAt: number;
      }>;
    };
  }>('/sync/events/push', async (request, reply) => {
    const { events } = request.body;
    if (!events || !Array.isArray(events) || events.length === 0) {
      return reply.code(400).send({ error: 'events array is required' });
    }
    const created: db.SwarmEvent[] = [];
    for (const evt of events) {
      let payload = evt.payload ?? null;
      const metadata = evt.metadata ?? null;
      if (payload && isLargePayload(payload)) {
        const ref = await storeLargePayload(evt.sessionId, evt.id, payload);
        payload = ref;
      }
      const event = db.createSwarmEvent({
        id: evt.id,
        sessionId: evt.sessionId,
        correlationId: evt.correlationId ?? null,
        type: evt.type,
        payload,
        metadata,
        createdAt: evt.createdAt,
      });
      created.push(event);
      if (!isNoiseEvent(evt.type)) {
        const item = toChatFeedItem({
          id: evt.id,
          type: evt.type,
          metadata: evt.metadata,
          correlationId: evt.correlationId ?? null,
          createdAt: evt.createdAt,
          payload: evt.payload ?? null,
          payloadWasBlobRef: false,
        });
        publishMutationEvent({
          sessionId: evt.sessionId,
          eventType: evt.type,
          payload: item,
        });
      }
    }
    return reply.code(201).send({ count: created.length, events: created });
  });

  app.get<{
    Params: { id: string };
    Querystring: { correlationId?: string; limit?: number; offset?: number };
  }>('/sessions/:id/events', async (request, reply) => {
    const session = db.getSwarmSession(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    markDeprecated(reply, 'GET /sessions/:id/events');
    return db.getSwarmEvents(request.params.id, {
      correlationId: request.query.correlationId,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
      offset: request.query.offset ? Number(request.query.offset) : undefined,
    });
  });

  app.get<{
    Params: { id: string };
    Querystring: { limit?: number; before?: string };
  }>('/sessions/:id/chat', async (request, reply) => {
    const session = db.getSwarmSession(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    const rawLimit = request.query.limit
      ? Number(request.query.limit)
      : undefined;
    const limit = Math.min(Math.max(rawLimit ?? 100, 1), 500);
    const page = db.getChatFeedEvents(
      request.params.id,
      limit,
      request.query.before
    );
    const items: ChatFeedItem[] = [];
    for (const evt of page.events) {
      const payloadWasBlobRef = isBlobRef(evt.payload);
      let payload = evt.payload;
      if (payloadWasBlobRef && evt.type !== 'toolResultBatch') {
        payload = await retrieveLargePayload(evt.payload as string);
      }
      const item = toChatFeedItem({
        id: evt.id,
        type: evt.type,
        metadata: evt.metadata,
        correlationId: evt.correlationId,
        createdAt: evt.createdAt,
        payload,
        payloadWasBlobRef,
      });
      if (item) items.push(item);
    }
    return reply.send({
      items,
      hasMore: page.hasMore,
      oldestCursor: page.oldestCursor,
    });
  });

  app.get<{
    Params: { id: string; eventId: string };
  }>('/sessions/:id/events/:eventId/content', async (request, reply) => {
    const session = db.getSwarmSession(request.params.id);
    if (!session) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    const event = db.getSwarmEvent(request.params.id, request.params.eventId);
    if (!event) {
      return reply.code(404).send({ error: 'Event not found' });
    }
    let payload: string | null;
    if (isBlobRef(event.payload)) {
      payload = await retrieveLargePayload(event.payload as string);
      if (payload === null) {
        return reply.code(404).send({ error: 'content unavailable' });
      }
    } else {
      payload = event.payload;
    }
    return reply.send({ id: event.id, type: event.type, payload });
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: number } }>(
    '/sessions/:id/events/latest',
    async (request, reply) => {
      const session = db.getSwarmSession(request.params.id);
      if (!session) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      markDeprecated(reply, 'GET /sessions/:id/events/latest');
      const limit = request.query.limit ? Number(request.query.limit) : 10;
      return db.getLatestSwarmEvents(request.params.id, limit);
    }
  );

  app.get<{ Querystring: { q: string } }>(
    '/events/search',
    async (request, reply) => {
      const { q } = request.query;
      if (!q) {
        return reply.code(400).send({ error: 'q query parameter is required' });
      }
      return db.searchSwarmEvents(q);
    }
  );

  // === Session Pipeline Routes ===

  app.get<{
    Querystring: {
      status?: string;
      exclude?: string;
      includeArchived?: string;
      sortBy?: 'createdAt' | 'updatedAt';
      sortDirection?: 'ASC' | 'DESC';
      limit?: string;
      offset?: string;
    };
  }>('/sessions', async (request, reply) => {
    const { status, sortBy, sortDirection, limit, offset } = request.query;
    const exclude = resolveSessionExclude(request.query);
    const sessions = db.listSwarmSessions({
      status,
      exclude,
      sortBy,
      sortDirection,
      limit: limit !== undefined ? Number(limit) : undefined,
      offset: offset !== undefined ? Number(offset) : undefined,
    });
    const totalCount = db.countSwarmSessions({ status, exclude });
    return reply.send({ sessions, count: totalCount });
  });

  // Lightweight single-session metadata (no events). Used by the swarm-memory
  // hook to read a session's personaId without pulling the full event log —
  // the log can be huge (giant tool-result payloads) and truncates at the
  // transport limit, producing malformed JSON.
  app.get<{ Params: { id: string } }>(
    '/sessions/:id',
    async (request, reply) => {
      const session = db.getSwarmSession(request.params.id);
      if (!session) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      return reply.send({ session });
    }
  );

  app.get<{ Params: { id: string } }>(
    '/sessions/:id/log',
    async (request, reply) => {
      const session = db.getSwarmSession(request.params.id);
      if (!session) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      const events = db.getSwarmEvents(request.params.id);
      const resolvedEvents = await Promise.all(
        events.map(async evt => {
          let payload = evt.payload;
          if (payload && payload.startsWith('blob:')) {
            try {
              payload = await retrieveLargePayload(payload);
            } catch {
              payload = null;
            }
          }
          return { ...evt, payload };
        })
      );
      return reply.send({
        session: {
          id: session.id,
          personaId: session.personaId,
          beaconId: session.beaconId,
          status: session.status,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          statusChangedAt: session.statusChangedAt,
        },
        events: resolvedEvents,
      });
    }
  );

  app.get<{ Params: { id: string } }>(
    '/sessions/:id/transcript',
    async (request, reply) => {
      const session = db.getSwarmSession(request.params.id);
      if (!session) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      const events = db.getSwarmEvents(request.params.id);
      const transcript = await buildSessionTranscript(
        session,
        events,
        retrieveLargePayload
      );
      return reply.send({
        session: {
          id: session.id,
          personaId: session.personaId,
          beaconId: session.beaconId,
          status: session.status,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          statusChangedAt: session.statusChangedAt,
        },
        transcript,
      });
    }
  );

  app.post<{ Params: { id: string } }>(
    '/sessions/:id/process',
    async (request, reply) => {
      const result = db.transitionSessionStatus(
        request.params.id,
        ['active', 'stale', 'ended'],
        'processing'
      );
      if ('error' in result) {
        const statusCode = result.error === 'Session not found' ? 404 : 409;
        return reply.code(statusCode).send(result);
      }
      const events = db.getSwarmEvents(request.params.id);
      const resolvedEvents = await Promise.all(
        events.map(async evt => {
          let payload = evt.payload;
          if (payload && payload.startsWith('blob:')) {
            try {
              payload = await retrieveLargePayload(payload);
            } catch {
              payload = null;
            }
          }
          return { ...evt, payload };
        })
      );
      publishMutationEvent({
        sessionId: request.params.id,
        eventType: 'session.processing',
        payload: { sessionId: request.params.id, status: 'processing' },
      });
      return reply.send({ session: result, events: resolvedEvents });
    }
  );

  app.post<{
    Params: { id: string };
    Body: { summary?: string; notes?: string };
  }>('/sessions/:id/processed', async (request, reply) => {
    const result = db.transitionSessionStatus(
      request.params.id,
      'processing',
      'processed'
    );
    if ('error' in result) {
      const statusCode = result.error === 'Session not found' ? 404 : 409;
      return reply.code(statusCode).send(result);
    }
    publishMutationEvent({
      sessionId: request.params.id,
      eventType: 'session.processed',
      payload: { sessionId: request.params.id, status: 'processed' },
    });
    return reply.send({ session: result });
  });

  app.post<{ Params: { id: string } }>(
    '/sessions/:id/end',
    async (request, reply) => {
      // Guarded manual end: pre-terminal statuses only. Archived sessions are
      // terminal and must be restored before they can end. (The beacon's sync
      // DELETE /sessions/:id remains the permissive authoritative end signal.)
      const result = db.transitionSessionStatus(
        request.params.id,
        ['active', 'stale', 'processing', 'processed'],
        'ended'
      );
      if ('error' in result) {
        const statusCode = result.error === 'Session not found' ? 404 : 409;
        return reply.code(statusCode).send(result);
      }
      return reply.send(result);
    }
  );

  app.post<{ Params: { id: string } }>(
    '/sessions/:id/archive',
    async (request, reply) => {
      const result = db.archiveSwarmSession(request.params.id);
      if ('error' in result) {
        const statusCode = result.error === 'Session not found' ? 404 : 409;
        return reply.code(statusCode).send(result);
      }
      publishMutationEvent({
        sessionId: request.params.id,
        eventType: 'session.archived',
        payload: { sessionId: request.params.id, status: 'archived' },
      });
      return reply.send({ session: result });
    }
  );

  app.post<{ Params: { id: string } }>(
    '/sessions/:id/restore',
    async (request, reply) => {
      const result = db.restoreSwarmSession(request.params.id);
      if ('error' in result) {
        const statusCode = result.error === 'Session not found' ? 404 : 409;
        return reply.code(statusCode).send(result);
      }
      publishMutationEvent({
        sessionId: request.params.id,
        eventType: 'session.processed',
        payload: { sessionId: request.params.id, status: 'processed' },
      });
      return reply.send({ session: result });
    }
  );

  app.patch<{
    Params: { id: string };
    Body: { personaId: string | null };
  }>('/sessions/:id/persona', async (request, reply) => {
    const { personaId } = request.body;
    const session = db.updateSwarmSessionPersona(request.params.id, personaId);
    if (!session) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    publishMutationEvent({
      sessionId: request.params.id,
      eventType: 'session.persona_changed',
      payload: { sessionId: request.params.id, personaId },
    });
    return session;
  });

  // === Tool Definition Routes ===

  app.post<{
    Body: {
      tools: Array<{
        name: string;
        description: string;
        defaultHidden: boolean;
      }>;
    };
  }>('/sync/tools/push', async (request, reply) => {
    const { tools } = request.body;
    if (!tools || !Array.isArray(tools) || tools.length === 0) {
      return reply.code(400).send({ error: 'tools array is required' });
    }
    for (const tool of tools) {
      db.upsertToolDefinition(
        tool.name,
        tool.description,
        tool.defaultHidden,
        'agent:push'
      );
    }
    return reply.code(201).send({ count: tools.length });
  });

  app.get('/tools/default-hidden', async (_request, reply) => {
    const tools = db.getDefaultHiddenTools();
    return reply.send({ tools: tools.map(t => t.name) });
  });
  // === Agent Location Routes ===

  app.post<{ Body: { agentId: string; beaconId: string; personaId?: string } }>(
    '/agents/location',
    async (request, reply) => {
      const { agentId, beaconId, personaId } = request.body;
      if (!agentId || !beaconId) {
        return reply
          .code(400)
          .send({ error: 'agentId and beaconId are required' });
      }
      const location = db.registerAgentLocation(
        agentId,
        beaconId,
        personaId ?? null
      );
      publishMutationEvent({
        sessionId: agentId,
        eventType: 'agent.connected',
        payload: { agentId, beaconId, personaId },
      });
      return reply.code(201).send(location);
    }
  );

  app.get<{ Params: { agentId: string } }>(
    '/agents/location/:agentId',
    async (request, reply) => {
      const location = db.getAgentLocation(request.params.agentId);
      if (!location) {
        return reply.code(404).send({ error: 'Agent location not found' });
      }
      const beacon = db.getBeacon(location.beaconId);
      return {
        ...location,
        beaconHost: beacon?.host,
        beaconPort: beacon?.port,
      };
    }
  );

  app.post<{ Params: { agentId: string } }>(
    '/agents/location/:agentId/heartbeat',
    async (request, reply) => {
      const location = db.updateAgentLocationHeartbeat(request.params.agentId);
      if (!location) {
        return reply.code(404).send({ error: 'Agent location not found' });
      }
      return { success: true };
    }
  );

  app.delete<{ Params: { agentId: string } }>(
    '/agents/location/:agentId',
    async (request, reply) => {
      const deleted = db.unregisterAgentLocation(request.params.agentId);
      if (!deleted) {
        return reply.code(404).send({ error: 'Agent location not found' });
      }
      publishMutationEvent({
        sessionId: request.params.agentId,
        eventType: 'agent.disconnected',
        payload: { agentId: request.params.agentId },
      });
      return { success: true };
    }
  );

  app.get<{ Querystring: { beaconId?: string } }>(
    '/agents/location',
    async request => {
      const { beaconId } = request.query;
      if (beaconId) {
        return db.listAgentLocationsByBeacon(beaconId);
      }
      return db.listAllAgentLocations();
    }
  );
}
