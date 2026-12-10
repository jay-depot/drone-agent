/**
 * WebSocket client for the swarm plugin.
 *
 * Manages the WebSocket connection to the beacon for real-time
 * inter-agent messaging.
 */

import type { DroneSwarmFragment } from 'drone-core';
import WebSocket from 'ws';
import { pinWsUpgrade } from 'drone-swarm-common';
import type { SwarmContext } from './context.js';
import {
  handleFragmentMessage,
  handleFragmentSyncMessage,
} from './fragment-messages.js';
import { refreshSwarmInfo, type SwarmBeaconInfo } from './swarm-info.js';
import { reloadFromBeacon } from './providers.js';

interface FragmentWsPayload {
  op?: 'set' | 'remove';
  fragment?: DroneSwarmFragment;
  fragments?: DroneSwarmFragment[];
}

/**
 * Build the beacon WebSocket URL for a given agent/session id. Shared by the
 * initial connect path and the session-recycle reconnect.
 */
export function buildWsUrl(baseUrl: string, sessionId: string): string {
  const wsProtocol = baseUrl.startsWith('https') ? 'wss' : 'ws';
  return `${wsProtocol}://${baseUrl.replace(/^https?:\/\//, '')}/ws?agentId=${sessionId}`;
}

/**
 * Connect to the beacon WebSocket and set up event handlers.
 */
export function connectWebSocket(ctx: SwarmContext): void {
  const { registration, wsUrl } = ctx;
  try {
    if (ctx.ws && ctx.ws.readyState !== WebSocket.CLOSED) {
      return;
    }
    // The beacon serves a self-signed cert, so CA validation is off; the peer
    // certificate is pinned by fingerprint instead (over wss only). The global
    // WHATWG WebSocket cannot carry TLS options, so the `ws` library is used.
    const wsOptions: WebSocket.ClientOptions = {};
    if (ctx.baseUrl.startsWith('https')) {
      // codeql[js/disabling-certificate-verification]
      wsOptions.rejectUnauthorized = false;
    }
    ctx.ws = new WebSocket(wsUrl, wsOptions);
    pinWsUpgrade(ctx.ws, ctx.expectedFingerprint, observed =>
      registration.logger.warn(
        `Beacon TLS fingerprint mismatch (got ${observed}); refusing socket`
      )
    );

    ctx.ws.onopen = () => {
      registration.logger.info('WebSocket connected to beacon');
      ctx.wsReconnectAttempts = 0;
      void refreshSwarmInfo(
        ctx.swarmInfo,
        ctx.baseUrl,
        registration.logger,
        ctx.fetch
      );
      void reloadFromBeacon(ctx);
      while (ctx.messageQueue.length > 0) {
        const msg = ctx.messageQueue.shift();
        if (ctx.ws && ctx.ws.readyState === WebSocket.OPEN) {
          ctx.ws.send(JSON.stringify({ type: 'message', payload: msg }));
        }
      }
    };

    ctx.ws.onmessage = event => {
      try {
        const wsMsg = JSON.parse(event.data.toString());
        if (wsMsg.type === 'message') {
          ctx.pendingMessages.push(wsMsg.payload);
          registration.logger.info(
            `Received message from ${wsMsg.payload.fromAgentId}`
          );
        } else if (wsMsg.type === 'userMessage') {
          // Interactive listen-mode: inject the message as a synthetic user
          // turn so the agent's LLM responds immediately (like a chat).
          const content = wsMsg.payload?.content;
          if (typeof content === 'string' && content.trim()) {
            const runtime = registration.request<{
              submitUserMessage?: (content: string) => Promise<string>;
              cancelCurrentRequest?: () => void;
            }>('runtime');
            if (wsMsg.payload?.steer === true) {
              // "Stop & Send": soft-cancel the current turn, then submit.
              runtime?.cancelCurrentRequest?.();
            }
            void runtime?.submitUserMessage?.(content).catch(err => {
              registration.logger.error(
                `Failed to submit user message: ${err}`
              );
            });
          }
        } else if (wsMsg.type === 'shutdown') {
          // Stage 1 of the beacon's terminate ladder: exit in-process so
          // onShutdown runs without an OS signal. This is the only graceful
          // path where SIGTERM is not catchable (e.g. Windows).
          const runtime = registration.request<{
            requestShutdown?: () => void;
          }>('runtime');
          if (runtime?.requestShutdown) {
            registration.logger.info('Beacon requested shutdown; exiting');
            runtime.requestShutdown();
          } else {
            registration.logger.warn(
              'Beacon requested shutdown but no shutdown handler is registered'
            );
          }
        } else if (wsMsg.type === 'connected') {
          registration.logger.info('WebSocket handshake complete');
          const info = wsMsg.payload?.info as SwarmBeaconInfo | undefined;
          if (info) {
            ctx.swarmInfo.applyBeaconInfo(info);
          }
          void refreshSwarmInfo(
            ctx.swarmInfo,
            ctx.baseUrl,
            registration.logger
          );
        } else if (wsMsg.type === 'ack') {
          registration.logger.info(
            `Message ${wsMsg.payload.messageId} acknowledged`
          );
        } else if (wsMsg.type === 'fragment') {
          handleFragmentMessage(
            ctx,
            (wsMsg.payload ?? {}) as FragmentWsPayload
          );
        } else if (wsMsg.type === 'fragmentSync') {
          handleFragmentSyncMessage(
            ctx,
            (wsMsg.payload ?? {}) as FragmentWsPayload
          );
        } else if (wsMsg.type === 'error') {
          registration.logger.error(
            `WebSocket error: ${wsMsg.payload.message}`
          );
        } else if (dispatchCustomWsMessage(ctx, wsMsg.type, wsMsg.payload)) {
          // Dispatched to a plugin-registered handler (e.g. the extensions
          // plugin's `injection` frames).
        } else {
          registration.logger.warn(
            `Ignoring unknown WebSocket message type: ${wsMsg.type}`
          );
        }
      } catch (err) {
        registration.logger.error(`Failed to parse WebSocket message: ${err}`);
      }
    };

    ctx.ws.onclose = event => {
      registration.logger.warn(
        `WebSocket closed: ${event.code} ${event.reason}`
      );
      ctx.ws = null;
      if (ctx.shuttingDown) {
        registration.logger.info(
          'WebSocket closed during shutdown; skipping reconnect'
        );
        return;
      }
      // Retry forever. The beacon is expected to come back after a restart,
      // and a live agent must always be reachable again; a capped budget would
      // strand an agent whose socket the beacon lost. Backoff caps at 15
      // minutes so a long outage stays cheap.
      ctx.wsReconnectAttempts++;
      const delay = Math.min(
        1000 * Math.pow(2, ctx.wsReconnectAttempts),
        15 * 60 * 1000
      );
      setTimeout(() => connectWebSocket(ctx), delay);
    };

    ctx.ws.onerror = error => {
      const message = (error as { message?: string }).message || String(error);
      registration.logger.error(`WebSocket error: ${message}`);
    };
  } catch (err) {
    registration.logger.error(`Failed to connect WebSocket: ${err}`);
  }
}

/**
 * Send a message to another agent or channel via WebSocket.
 */
export function sendMessage(
  ctx: SwarmContext,
  toAgentId: string | undefined,
  toChannel: string | undefined,
  body: string
): void {
  const payload = { toAgentId, toChannel, body };
  if (ctx.ws && ctx.ws.readyState === WebSocket.OPEN) {
    ctx.ws.send(JSON.stringify({ type: 'message', payload }));
  } else {
    ctx.messageQueue.push(payload);
  }
}

/**
 * Subscribe to a channel.
 */
export function subscribeToChannel(ctx: SwarmContext, channel: string): void {
  if (ctx.ws && ctx.ws.readyState === WebSocket.OPEN) {
    ctx.ws.send(JSON.stringify({ type: 'subscribe', payload: { channel } }));
  }
}

/**
 * Unsubscribe from a channel.
 */
export function unsubscribeFromChannel(
  ctx: SwarmContext,
  channel: string
): void {
  if (ctx.ws && ctx.ws.readyState === WebSocket.OPEN) {
    ctx.ws.send(JSON.stringify({ type: 'unsubscribe', payload: { channel } }));
  }
}

/**
 * Get and clear pending messages.
 */
export function getPendingMessages(ctx: SwarmContext) {
  const messages = [...ctx.pendingMessages];
  ctx.pendingMessages.length = 0;
  return messages;
}

/**
 * Dispatch an inbound frame to handlers registered via
 * `DroneSwarmCapability.registerWsHandler`. Best-effort: a handler throwing
 * never breaks the socket loop. Returns true when at least one handler ran.
 */
export function dispatchCustomWsMessage(
  ctx: SwarmContext,
  type: string,
  payload: unknown
): boolean {
  const handlers = ctx.wsHandlers.get(type);
  if (!handlers || handlers.size === 0) return false;
  for (const handler of handlers) {
    try {
      handler(payload, { type, payload });
    } catch (err) {
      ctx.registration.logger.error(`WS handler for "${type}" threw: ${err}`);
    }
  }
  return true;
}
