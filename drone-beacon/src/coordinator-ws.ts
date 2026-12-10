import WebSocket from 'ws';
import type { TlsIdentity } from 'drone-swarm-common/tls';
import { pinWsUpgrade } from 'drone-swarm-common';
import { logger } from './logger.js';
import { announceFingerprint } from './fingerprint-announce.js';
import { triggerCoordinatorSync } from './routes/context.js';
import {
  handleSpawnAgent,
  handleListSpawns,
  handleGetSpawn,
  handleTerminateSpawn,
} from './routes/spawn-handlers.js';
import {
  handleDeliverMessage,
  handleDeliverUserMessage,
} from './routes/message-handlers.js';
import {
  handleInject,
  handleInjectRemove,
  type ExtensionInjectionPayload,
} from './routes/extension-handlers.js';

/**
 * Beacon-side reverse-channel WebSocket client.
 *
 * The beacon opens an outbound WebSocket to the coordinator's `/ws/beacon`
 * endpoint, presenting its TLS client certificate (mTLS). The coordinator
 * pushes spawn/message commands down the channel; this client dispatches them
 * to the shared handlers and replies with the response.
 */

interface CommandMessage {
  type: 'command';
  id: string;
  command: string;
  payload?: Record<string, unknown>;
}

let ws: WebSocket | null = null;
let coordinatorUrl = '';
let tlsIdentity: TlsIdentity | undefined;
let expectedFingerprint: string | undefined;
let reconnectTimer: NodeJS.Timeout | null = null;
let stopped = false;
let attempts = 0;

/**
 * Start the reverse-channel client. Connects to the coordinator's `/ws/beacon`
 * endpoint, reconnecting with exponential backoff on disconnect.
 */
export function startCoordinatorWsClient(
  url: string,
  identity?: TlsIdentity,
  pinnedFingerprint?: string
): void {
  coordinatorUrl = url;
  tlsIdentity = identity;
  expectedFingerprint = pinnedFingerprint;
  stopped = false;
  connect();
}

/** Stop the client and close any open connection. */
export function stopCoordinatorWsClient(): void {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      // best-effort
    }
    ws = null;
  }
}

function connect(): void {
  if (stopped || !coordinatorUrl) {
    return;
  }

  logger.info(
    `Connecting to coordinator reverse channel at ${coordinatorUrl} (client certificate: ${tlsIdentity ? 'present' : 'ABSENT'})`
  );
  const protocol = coordinatorUrl.startsWith('https:') ? 'wss:' : 'ws:';
  const wsUrl = protocol + coordinatorUrl.slice(coordinatorUrl.indexOf('//'));

  const options: WebSocket.ClientOptions = {
    // codeql[js/disabling-certificate-verification]
    // Self-signed coordinator cert; the peer certificate is pinned below via
    // pinWsUpgrade (a fingerprint mismatch destroys the socket).
    rejectUnauthorized: false,
  };
  if (tlsIdentity) {
    options.cert = tlsIdentity.certPem;
    options.key = tlsIdentity.keyPem;
  }

  try {
    ws = new WebSocket(`${wsUrl}/ws/beacon`, options);
  } catch (err) {
    logger.warn(`Reverse-channel connection failed: ${err}`);
    scheduleReconnect();
    return;
  }

  pinWsUpgrade(ws, expectedFingerprint, observed =>
    logger.warn(
      `Coordinator TLS fingerprint mismatch on WS upgrade (got ${observed}); refusing socket`
    )
  );

  ws.on('open', () => {
    logger.info('Connected to coordinator reverse channel');
    // Successful open: reset reconnect backoff to its floor.
    attempts = 0;
    // Post-reconnect (e.g. wake from sleep): re-announce the fingerprint
    // confirmation if the coordinator has not yet approved the beacon.
    announceFingerprint();
  });

  ws.on('message', data => {
    let msg: CommandMessage;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type !== 'command' || !msg.id) {
      return;
    }
    void handleCommand(msg);
  });

  ws.on('close', () => {
    logger.info('Coordinator reverse channel closed');
    ws = null;
    scheduleReconnect();
  });

  ws.on('error', err => {
    logger.warn(`Reverse-channel error: ${err.message}`);
  });
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer) {
    return;
  }
  // Exponential backoff starting at 1s, capped at 30s.
  const delay = Math.min(1000 * 2 ** attempts, 30000);
  attempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

async function handleCommand(msg: CommandMessage): Promise<void> {
  let status = 200;
  let ok = true;
  let body: unknown;

  try {
    switch (msg.command) {
      case 'spawn': {
        const result = await handleSpawnAgent(msg.payload ?? {});
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      case 'deliverUserMessage': {
        const result = handleDeliverUserMessage(
          (msg.payload ?? {}) as unknown as Parameters<
            typeof handleDeliverUserMessage
          >[0]
        );
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      case 'listSpawns': {
        body = handleListSpawns(msg.payload?.status as string | undefined);
        break;
      }
      case 'getSpawn': {
        const result = await handleGetSpawn(msg.payload?.spawnId as string);
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      case 'terminateSpawn': {
        const result = await handleTerminateSpawn(
          msg.payload?.spawnId as string
        );
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      case 'deliverMessage': {
        const result = handleDeliverMessage(
          (msg.payload ?? {}) as unknown as Parameters<
            typeof handleDeliverMessage
          >[0]
        );
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      case 'configChanged': {
        // Coordinator nudge: re-pull config immediately. The periodic sync
        // remains the source of truth — this just collapses the latency.
        void triggerCoordinatorSync().catch(err => {
          logger.warn(`configChanged sync failed: ${err}`);
        });
        break;
      }
      case 'fragmentsChanged': {
        // Coordinator nudge: re-pull fragments immediately. Same sync path
        // as configChanged (one sync pulls both); the distinct command keeps
        // the two triggers distinguishable in logs.
        void triggerCoordinatorSync().catch(err => {
          logger.warn(`fragmentsChanged sync failed: ${err}`);
        });
        break;
      }
      case 'inject': {
        const result = handleInject(
          (msg.payload ?? {}) as unknown as ExtensionInjectionPayload
        );
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      case 'injectRemove': {
        const result = handleInjectRemove(
          (msg.payload ?? {}) as unknown as ExtensionInjectionPayload
        );
        status = result.status;
        ok = result.status < 400;
        body = result.body;
        break;
      }
      default:
        status = 400;
        ok = false;
        body = { error: `Unknown command: ${msg.command}` };
    }
  } catch (err) {
    status = 500;
    ok = false;
    body = { error: err instanceof Error ? err.message : 'Unknown error' };
  }

  const response = JSON.stringify({
    type: 'response',
    id: msg.id,
    ok,
    status,
    body,
  });

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(response);
  }
}

/** For tests: reset the connection state. */
export function resetCoordinatorWsClient(): void {
  stopCoordinatorWsClient();
  attempts = 0;
}
