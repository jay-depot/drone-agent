import WebSocket from 'ws';
import { logger } from './logger.js';
import { setCoordinatorLink } from './beacon-info.js';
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
import {
  getCoordinatorCertPem,
  reloadCoordinatorTrust,
} from './coordinator-trust.js';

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
let tlsIdentity: { certPem: string; keyPem: string } | undefined;
let getTlsIdentityProvider:
  (() => { certPem: string; keyPem: string } | undefined) | undefined;
let reconnectTimer: NodeJS.Timeout | null = null;
let stopped = false;
let attempts = 0;

/**
 * Publish the reverse-channel state to the beacon's self-description, which
 * `GET /info` and the agent WS handshake both read. `readyState` is read
 * live so a socket that died without firing `close` cannot report OPEN.
 */
function publishLinkState(): void {
  setCoordinatorLink({
    configured: coordinatorUrl !== '',
    connected: ws !== null && ws.readyState === WebSocket.OPEN,
  });
}

/**
 * Start the reverse-channel client. Connects to the coordinator's `/ws/beacon`
 * endpoint, reconnecting with exponential backoff on disconnect.
 */
export function startCoordinatorWsClient(
  url: string,
  identity?: { certPem: string; keyPem: string }
): void {
  coordinatorUrl = url;
  tlsIdentity = identity;
  stopped = false;
  publishLinkState();
  void connect();
}

/**
 * Inject the live TLS-identity source (ADR 333). The beacon's session-key
 * holder is created in `index.ts` and filled in place; this lets a reconnect
 * present the current key instead of the startup snapshot.
 */
export function setCoordinatorTlsIdentityProvider(
  provider: () => { certPem: string; keyPem: string } | undefined
): void {
  getTlsIdentityProvider = provider;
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
  publishLinkState();
}

async function connect(): Promise<void> {
  if (stopped || !coordinatorUrl) {
    return;
  }

  // A one-shot `--pre-approval-token-path` redemption may rewrite the
  // identity, the TLS identity and the pinned coordinator certificate while
  // this beacon is running. Re-read all three before the socket opens so the
  // reconnect presents the fresh keys (DEC-L).
  // A failed reload must not reject `connect()`: it runs under `void connect()`,
  // and the beacon's unhandled-rejection handler exits the process. Fall back
  // to the state already in memory and retry on the next reconnect.
  await reloadCoordinatorTrust().catch(err => {
    logger.warn(`Coordinator trust reload before connect failed: ${err}`);
  });

  const clientIdentity = getTlsIdentityProvider?.() ?? tlsIdentity;
  logger.info(
    `Connecting to coordinator reverse channel at ${coordinatorUrl} (client certificate: ${clientIdentity ? 'present' : 'ABSENT'})`
  );
  const protocol = coordinatorUrl.startsWith('https:') ? 'wss:' : 'ws:';
  const wsUrl = protocol + coordinatorUrl.slice(coordinatorUrl.indexOf('//'));

  const options: WebSocket.ClientOptions = {
    // The coordinator cert is self-signed, so it is its own root: pinning the
    // exact PEM as `ca` makes Node validate the peer against it, and no other
    // certificate chains to it.
    ca: getCoordinatorCertPem(),
    checkServerIdentity: () => undefined as unknown as boolean,
  };
  // The session-key holder starts empty and is filled after issuance, so
  // present a client cert only once one exists (ADR 333).
  if (clientIdentity?.certPem && clientIdentity?.keyPem) {
    options.cert = clientIdentity.certPem;
    options.key = clientIdentity.keyPem;
  }

  try {
    ws = new WebSocket(`${wsUrl}/ws/beacon`, options);
  } catch (err) {
    logger.warn(`Reverse-channel connection failed: ${err}`);
    scheduleReconnect();
    publishLinkState();
    return;
  }

  ws.on('open', () => {
    logger.info('Connected to coordinator reverse channel');
    // Successful open: reset reconnect backoff to its floor.
    attempts = 0;
    publishLinkState();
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
    publishLinkState();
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
    void connect();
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
        // Awaited: a tools injection resolves only once the agent confirms its
        // registry, so `handleCommand` answers the coordinator with a real
        // applied/unconfirmed verdict instead of "socket write succeeded".
        const result = await handleInject(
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
  getTlsIdentityProvider = undefined;
}
