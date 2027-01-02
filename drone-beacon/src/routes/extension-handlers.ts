import * as wsServer from '../ws-server.js';

/**
 * Beaconside handler for the coordinator's `inject` / `injectRemove` commands.
 * The coordinator resolves the host beacon and forwards the injection; the
 * beacon relays it to the target agent over the agent WebSocket as an
 * `injection` frame. The agent-side `extensions` plugin owns the state.
 */

export interface ExtensionInjectionPayload {
  /** Extension node id that pushed the injection. */
  extensionId: string;
  /** Recipient agent/session id. */
  target: string;
  kind: 'fragment' | 'reminder' | 'tools';
  /** Caller-chosen injection id (present on `inject`, optional on remove). */
  id?: string;
  injectionId?: string;
  content?: string;
  phase?: 'header' | 'footer';
  ttlMs?: number;
  tools?: Array<{ capability: string }>;
}

/** Relay a raw injection frame to the target agent. */
function sendInjection(
  target: string,
  type: 'injection' | 'injectionRemove',
  payload: ExtensionInjectionPayload
): { status: number; body: unknown } {
  if (!target) {
    return { status: 400, body: { error: 'target is required' } };
  }
  if (!wsServer.isAgentConnected(target)) {
    return {
      status: 404,
      body: { error: 'Agent not connected', code: 'AGENT_NOT_CONNECTED' },
    };
  }
  const delivered = wsServer.sendToAgent(target, { type, payload });
  if (!delivered) {
    return { status: 503, body: { error: 'Failed to deliver injection' } };
  }
  return { status: 200, body: { success: true, delivered: true } };
}

/**
 * How long the beacon waits for an agent to confirm a tools injection before
 * answering "accepted but unconfirmed". A cold agent can take a moment to
 * reconcile its registry, and a slow ack is not a failure.
 */
const INJECTION_ACK_TIMEOUT_MS = 5000;

/**
 * Handle the coordinator's `inject` command.
 *
 * A `tools` injection is confirmed end-to-end: the frame is relayed, then the
 * beacon waits for the agent's `injectionAck`, which the extensions plugin
 * sends only AFTER reconciling its registry. That makes `applied: true` mean
 * "the capabilities are registered in this session" rather than "the socket
 * write succeeded" -- the difference the gateway's schedule-readiness check
 * depends on.
 *
 * Fragments and reminders are not awaited: they carry no readiness signal, and
 * blocking on them would only add latency.
 */
export async function handleInject(
  payload: ExtensionInjectionPayload
): Promise<{ status: number; body: unknown }> {
  const injectionId = payload.id ?? payload.injectionId;
  // Arm the waiter BEFORE relaying. A fast agent could otherwise ack before
  // the resolver is installed and the verdict would be lost -- which presents
  // as a spurious 202 on a perfectly good injection.
  const ackPromise =
    payload.kind === 'tools' && injectionId
      ? wsServer.awaitInjectionAck(injectionId, INJECTION_ACK_TIMEOUT_MS)
      : null;
  const relayed = sendInjection(payload.target, 'injection', {
    ...payload,
    id: injectionId,
  });
  if (relayed.status >= 400) return relayed;
  if (!ackPromise) return relayed;

  const applied = await ackPromise;
  return applied
    ? { status: 200, body: { success: true, delivered: true, applied: true } }
    : {
        // Accepted but unconfirmed: the agent holds the frame and may still
        // apply it. Never a 5xx -- the injection is not lost.
        status: 202,
        body: { success: true, delivered: true, applied: false },
      };
}

/** Handle the coordinator's `injectRemove` command. */
export function handleInjectRemove(payload: ExtensionInjectionPayload): {
  status: number;
  body: unknown;
} {
  return sendInjection(payload.target, 'injectionRemove', payload);
}
