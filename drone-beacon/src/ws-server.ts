import type { DroneSwarmFragment } from 'drone-core';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from '@fastify/websocket';
import * as db from './db/index.js';
import { logger } from './logger.js';
import { getBeaconInfo } from './beacon-info.js';

// Error codes
export const ERROR_MISSING_AGENT_ID = 4001;
export const ERROR_AGENT_NOT_REGISTERED = 4002;
export const ERROR_NON_LOCAL_CONNECTION = 4003;

/**
 * Check if a connection is from a local address.
 * Local sources are loopback addresses and the machine's own network
 * interfaces. Remote beacons are not supported, so private-LAN ranges are
 * not treated as local.
 */
export function isLocalConnection(ip: string | undefined): boolean {
  if (!ip) return false;
  // Strip the IPv4-mapped IPv6 prefix before range checks.
  const normalized = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return (
    normalized === '127.0.0.1' ||
    ip === '::1' ||
    normalized.startsWith('192.168.') || // Local network
    normalized.startsWith('10.') || // Local network
    // RFC1918 172.16.0.0/12 spans 172.16.0.0 - 172.31.255.255 (Docker
    // networks live here); a prefix check on '172.16.' wrongly excludes
    // 172.17-172.31.
    /^172\.(1[6-9]|2\d|3[01])\./.test(normalized) || // Private network
    normalized.startsWith('169.254.') // Link-local
  );
}

interface WSConnection {
  socket: WebSocket;
  agentId: string;
}

// Map of agentId -> connection
const connections = new Map<string, WSConnection>();

// Channel subscriptions: channel -> Set<agentId>
const channelSubscriptions = new Map<string, Set<string>>();

/**
 * Injection acks awaited by `awaitInjectionAck`, keyed by injection id.
 *
 * An entry is installed *before* the injection frame is written, so a fast
 * agent cannot race ahead of its own resolver. Every entry is removed on ack,
 * on timeout, or when the target agent disconnects.
 */
const pendingInjectionAcks = new Map<string, (applied: boolean) => void>();

/**
 * Wait for the target agent to acknowledge an injection.
 *
 * Resolves `true` only when the agent reports that the tools are registered in
 * its session; `false` on timeout. Deliberately resolves rather than rejects:
 * an unconfirmed injection is a degraded result, not an error, and the caller
 * answers 202 rather than failing the turn.
 */
export function awaitInjectionAck(
  injectionId: string,
  timeoutMs = 5000
): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const settle = (applied: boolean): void => {
      clearTimeout(timer);
      pendingInjectionAcks.delete(injectionId);
      resolve(applied);
    };
    const timer = setTimeout(() => settle(false), timeoutMs);
    timer.unref?.();
    pendingInjectionAcks.set(injectionId, applied => settle(applied));
  });
}

/** Resolve a pending injection ack, if one is waiting for this id. */
function resolveInjectionAck(injectionId: string, applied: boolean): void {
  pendingInjectionAcks.get(injectionId)?.(applied);
}

export function getConnection(agentId: string): WSConnection | undefined {
  return connections.get(agentId);
}

export function getConnectedAgents(): string[] {
  return Array.from(connections.keys());
}

export function isAgentConnected(agentId: string): boolean {
  return connections.has(agentId);
}

/**
 * Subscribe an agent to a channel via REST API.
 * This is a convenience wrapper that can be called from the REST routes.
 */
export function restSubscribeToChannel(agentId: string, channel: string): void {
  subscribeToChannel(agentId, channel);
}

export function restUnsubscribeFromChannel(
  agentId: string,
  channel: string
): void {
  unsubscribeFromChannel(agentId, channel);
}

function subscribeToChannel(agentId: string, channel: string): void {
  let subs = channelSubscriptions.get(channel);
  if (!subs) {
    subs = new Set();
    channelSubscriptions.set(channel, subs);
  }
  subs.add(agentId);
  logger.info(`Agent ${agentId} subscribed to channel ${channel}`);
}

function unsubscribeFromChannel(agentId: string, channel: string): void {
  const subs = channelSubscriptions.get(channel);
  if (subs) {
    subs.delete(agentId);
    if (subs.size === 0) {
      channelSubscriptions.delete(channel);
    }
  }
}

export function sendToAgent(agentId: string, message: object): boolean {
  const conn = connections.get(agentId);
  if (!conn) {
    return false;
  }
  // The ws library reports readyState as a number (1 === OPEN) while the
  // WHATWG WebSocket reports the 'OPEN' string; accept both so server-side
  // pushes cannot be silently dropped by a ready-state representation
  // mismatch.
  // (Widened deliberately: @types/ws types the field as numeric-only, but the
  // runtime accepts the WHATWG string form, so the defensive check must type.)
  const readyState: unknown = conn.socket.readyState;
  if (readyState !== 1 && readyState !== 'OPEN') {
    return false;
  }
  conn.socket.send(JSON.stringify(message));
  return true;
}

export function sendToChannel(channel: string, message: object): number {
  const subs = channelSubscriptions.get(channel);
  if (!subs) return 0;

  let count = 0;
  for (const agentId of subs) {
    if (sendToAgent(agentId, message)) {
      count++;
    }
  }
  return count;
}

// ── Fragment push helpers ──────────────────────────────────────────────

/**
 * Push a single fragment op to one agent. The agent stores it in its
 * in-memory fragment store and re-renders its prompt fragments next round.
 */
export function pushFragmentToAgent(
  agentId: string,
  op: 'set' | 'remove',
  fragment: DroneSwarmFragment
): boolean {
  return sendToAgent(agentId, {
    type: 'fragment',
    payload: { op, fragment },
  });
}

/**
 * Send the full merged fragment set to every connected agent. Used for
 * broadcast deltas (set/delete) where per-agent targeting is pointless
 * (count ≤ 5 keeps payloads tiny) and after coordinator mirror changes.
 */
export function pushFragmentSyncToAllConnected(): void {
  for (const agentId of connections.keys()) {
    sendToAgent(agentId, {
      type: 'fragmentSync',
      payload: { fragments: db.listMergedForAgent(agentId) },
    });
  }
}

interface WSMessage {
  type:
    | 'message'
    | 'ack'
    | 'ping'
    | 'pong'
    | 'subscribe'
    | 'unsubscribe'
    | 'fragmentAck'
    | 'injectionAck';
  payload: unknown;
}

interface MessagePayload {
  toAgentId?: string;
  toChannel?: string;
  body: string;
}

interface AckPayload {
  messageId: string;
}

interface ChannelPayload {
  channel: string;
}

function handleMessage(agentId: string, wsMsg: WSMessage): void {
  switch (wsMsg.type) {
    case 'message': {
      const payload = wsMsg.payload as MessagePayload;
      const { toAgentId, toChannel, body } = payload;

      if (!toAgentId && !toChannel) {
        sendToAgent(agentId, {
          type: 'error',
          payload: { message: 'Must specify toAgentId or toChannel' },
        });
        return;
      }

      // Create message in database
      const message = db.createMessage(
        agentId,
        toAgentId ?? null,
        toChannel ?? null,
        body
      );
      logger.info(
        `Message ${message.id} from ${agentId} to ${toAgentId ?? toChannel}`
      );

      // Deliver to recipient(s)
      if (toAgentId) {
        // Direct message
        if (connections.has(toAgentId)) {
          // Recipient connected - push immediately
          sendToAgent(toAgentId, {
            type: 'message',
            payload: {
              id: message.id,
              fromAgentId: agentId,
              channel: null,
              body: JSON.parse(body),
              receivedAt: Date.now(),
            },
          });
          // Mark as delivered
          db.markMessageDelivered(message.id);
        }
        // If not connected, message stays in DB as unread
      } else if (toChannel) {
        // Channel broadcast
        const count = sendToChannel(toChannel, {
          type: 'message',
          payload: {
            id: message.id,
            fromAgentId: agentId,
            channel: toChannel,
            body: JSON.parse(body),
            receivedAt: Date.now(),
          },
        });
        logger.info(
          `Broadcast to ${count} subscribers on channel ${toChannel}`
        );
        // Mark as delivered for all (for cleanup purposes)
        db.markMessageDelivered(message.id);
      }

      // Confirm to sender
      sendToAgent(agentId, {
        type: 'ack',
        payload: { messageId: message.id, status: 'sent' },
      });
      break;
    }

    case 'ack': {
      const payload = wsMsg.payload as AckPayload;
      db.markMessageDelivered(payload.messageId);
      logger.debug(`Message ${payload.messageId} acknowledged by ${agentId}`);
      break;
    }

    case 'ping': {
      sendToAgent(agentId, { type: 'pong' });
      break;
    }

    case 'pong': {
      // Keepalive acknowledged
      break;
    }

    case 'subscribe': {
      const payload = wsMsg.payload as ChannelPayload;
      subscribeToChannel(agentId, payload.channel);
      sendToAgent(agentId, {
        type: 'ack',
        payload: {
          messageId: 'subscribe',
          status: 'subscribed',
          channel: payload.channel,
        },
      });
      break;
    }

    case 'unsubscribe': {
      const payload = wsMsg.payload as ChannelPayload;
      unsubscribeFromChannel(agentId, payload.channel);
      sendToAgent(agentId, {
        type: 'ack',
        payload: {
          messageId: 'unsubscribe',
          status: 'unsubscribed',
          channel: payload.channel,
        },
      });
      break;
    }

    case 'fragmentAck': {
      // Reserved no-op for forward compatibility: agents may acknowledge
      // fragment pushes; resync is the authoritative ack.
      break;
    }

    case 'injectionAck': {
      // The agent's extensions plugin applies tool selections synchronously,
      // so this ack means "the tools are registered in that session" rather
      // than "the frame arrived". Resolves whichever invoke is waiting.
      const payload = wsMsg.payload as
        | { injectionId?: string; applied?: boolean }
        | undefined;
      if (payload?.injectionId) {
        resolveInjectionAck(payload.injectionId, payload.applied === true);
      }
      break;
    }

    default:
      logger.warn(`Unknown WS message type: ${(wsMsg as WSMessage).type}`);
  }
}

export async function registerWebSocketServer(
  app: FastifyInstance,
  options: { enforceLocalOnly?: boolean } = {}
): Promise<void> {
  // Register WebSocket plugin
  await app.register(import('@fastify/websocket'), {
    options: {
      maxPayload: 1024 * 1024, // 1MB max message size
    },
  });

  // WebSocket upgrade handler
  app.get('/ws', { websocket: true }, (socket, request) => {
    // Check for local-only connection
    const ip = request.ip || request.socket?.remoteAddress;
    if (options.enforceLocalOnly !== false && !isLocalConnection(ip)) {
      logger.warn(`Rejected non-local WebSocket connection from ${ip}`);
      socket.close(
        ERROR_NON_LOCAL_CONNECTION,
        'Non-local connections not allowed'
      );
      return;
    }

    const agentId = (request.query as Record<string, string>).agentId;

    if (!agentId) {
      socket.close(ERROR_MISSING_AGENT_ID, 'Missing agentId query parameter');
      return;
    }

    // Verify agent is registered
    const agent = db.getAgent(agentId);
    if (!agent) {
      socket.close(ERROR_AGENT_NOT_REGISTERED, 'Agent not registered');
      return;
    }

    // Store connection
    connections.set(agentId, { socket, agentId });
    logger.info(`Agent ${agentId} connected via WebSocket`);

    // Deliver any unread messages on connect
    const unreadMessages = db.listMessagesForAgent(agentId, true);
    for (const msg of unreadMessages) {
      sendToAgent(agentId, {
        type: 'message',
        payload: {
          id: msg.id,
          fromAgentId: msg.fromAgentId,
          channel: msg.channel,
          body: JSON.parse(msg.body),
          receivedAt: msg.createdAt,
        },
      });
    }
    if (unreadMessages.length > 0) {
      logger.info(
        `Delivered ${unreadMessages.length} unread messages to ${agentId}`
      );
    }

    // Full fragment-state delivery: the agent's fragment store is rebuilt
    // from this set, so reconnects converge without an ack protocol.
    sendToAgent(agentId, {
      type: 'fragmentSync',
      payload: { fragments: db.listMergedForAgent(agentId) },
    });

    // Handle incoming messages
    socket.on('message', (data: Buffer) => {
      try {
        const wsMsg = JSON.parse(data.toString()) as WSMessage;
        handleMessage(agentId, wsMsg);
      } catch (err) {
        logger.error(err, 'Failed to parse WebSocket message');
        socket.send(
          JSON.stringify({
            type: 'error',
            payload: { message: 'Invalid message format' },
          })
        );
      }
    });

    // Handle disconnect
    socket.on('close', () => {
      connections.delete(agentId);
      logger.info(`Agent ${agentId} disconnected from WebSocket`);

      // Unsubscribe from all channels
      for (const subs of channelSubscriptions.values()) {
        subs.delete(agentId);
      }
    });

    // Send welcome message
    socket.send(
      JSON.stringify({
        type: 'connected',
        payload: { agentId, info: getBeaconInfo() },
      })
    );
  });

  logger.info(
    `WebSocket server registered at /ws (local-only: ${options.enforceLocalOnly !== false})`
  );
}

// Cleanup old messages periodically
let cleanupInterval: NodeJS.Timeout | null = null;

export function startMessageCleanup(): void {
  // Run cleanup every hour
  cleanupInterval = setInterval(
    () => {
      const deleted = db.cleanupOldMessages(24);
      if (deleted > 0) {
        logger.info(`Message cleanup: removed ${deleted} old messages`);
      }
    },
    60 * 60 * 1000
  );
  logger.info(`Message cleanup scheduled every hour (retention: 24h)`);
}

export function stopMessageCleanup(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
    logger.info('Message cleanup stopped');
  }
}
