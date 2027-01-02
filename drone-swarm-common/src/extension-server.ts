import WebSocket from 'ws';
import { loadOrCreateIdentity } from './identity.js';
import { createSessionKeyHolder } from './session-key-holder.js';
import { createCoordinatorFetch } from './coordinator-fetch.js';
import { loadCoordinatorTrust } from './coordinator-trust.js';
import { logger } from './logger.js';
import {
  EXTENSION_PROTOCOL_VERSION,
  type DroneExtensionCapability,
  type DroneExtensionManifest,
  type DroneSessionSnapshot,
  type DroneSessionEndedEvent,
} from 'drone-core';

/**
 * SDK for a swarm extension node: an external service that connects to the
 * coordinator over the beacon protocol and additionally declares a capability
 * manifest. Owns identity/TLS generation, registration, the reverse-channel
 * WebSocket (connect + reconnect), manifest declaration, inbound command/event
 * dispatch, and injection/base upload helpers.
 *
 * v0 is local-only. The node connects to the coordinator's unencrypted web
 * port, which is bound to loopback. With no client certificate the node id is
 * claimed (ADR 257), and registration is auto-approved because the caller is
 * local. Pointing the node at an `https:` coordinator URL keeps the mTLS path,
 * but the SDK does not implement the mTLS approval handshake, so such a node
 * stays pending.
 */

export interface InvokeCtx {
  /** Caller kind: a UI/external action or an agent tool call. */
  caller: 'ui' | 'agent';
  /** Agent session id for tool calls; undefined for UI actions. */
  sessionId?: string;
}

export interface InvokeResult {
  ok: boolean;
  status?: number;
  body?: unknown;
}

export interface ExtensionNodeHandlers {
  onInvokeAction?: (
    cap: string,
    params: unknown,
    ctx: InvokeCtx
  ) => Promise<InvokeResult>;
  onInvokeTool?: (
    cap: string,
    params: unknown,
    ctx: InvokeCtx
  ) => Promise<InvokeResult>;
  onSessionStarted?: (snapshot: DroneSessionSnapshot) => void | Promise<void>;
  onSessionEnded?: (session: DroneSessionEndedEvent) => void | Promise<void>;
}

export interface BundleFileInput {
  name: string;
  contentBase64: string;
  contentType?: string;
}

export interface ExtensionNode {
  /** mTLS-authenticated fetch bound to the coordinator (TOFU-pinned). */
  getFetch(): typeof fetch;
  /** Push a persistent prompt fragment into a target session. */
  injectFragment(input: {
    target: string;
    id: string;
    content: string;
    phase?: 'header' | 'footer';
    ttlMs?: number;
  }): void;
  /** Queue a one-shot system reminder into a target session. */
  injectReminder(input: { target: string; id: string; content: string }): void;
  /**
   * Select capabilities from the catalog as tools for a target session.
   *
   * Resolves once the target agent confirms it has registered them in its
   * session (`applied: true`), or `false` when the confirmation did not arrive
   * in time. Callers that gate readiness on the tools being present MUST wait
   * for this rather than assume the frame's delivery implies the effect.
   */
  injectTools(input: {
    target: string;
    capabilities: string[];
  }): Promise<{ applied: boolean }>;
  /** Remove a prior injection (or all of a kind when injectionId is omitted). */
  removeInjection(input: {
    target: string;
    kind: 'fragment' | 'reminder' | 'tools';
    injectionId?: string;
    tools?: string[];
  }): void;
  /** Re-declare the manifest (replace semantics). */
  declareManifest(manifest: DroneExtensionManifest): void;
  /** Upload/replace a front-end bundle. */
  uploadBundle(input: {
    name: string;
    version: string;
    files: BundleFileInput[];
  }): Promise<{ hash: string }>;
  /** Close the WebSocket and stop reconnecting. */
  stop(): Promise<void>;
}

export interface CreateExtensionNodeOptions {
  coordinatorUrl: string;
  dataDir: string;
  id: string;
  name: string;
  capabilities: DroneExtensionCapability[];
  handlers?: ExtensionNodeHandlers;
  /**
   * The address other swarm members should use to reach this node. Extensions
   * have no listen port, so no port is registered. v0 extensions are
   * local-only, so this defaults to loopback (ADR 257).
   */
  host?: string;
  /**
   * When `false`, `createExtensionNode` resolves before registration completes
   * and retries registration in the background with exponential backoff. When
   * `true` (the default), a registration failure no longer rejects: the node
   * opens the socket (which the coordinator will refuse until it is registered)
   * and retries registration in the background.
   */
  awaitRegistration?: boolean;
  /** Bounded timeout for coordinator HTTP requests. Unset means no timeout. */
  requestTimeoutMs?: number;
  /**
   * The coordinator's TLS certificate PEM to pin as the `ca` value. When unset,
   * the node reads `<dataDir>/coordinator-trust.json` if present.
   */
  expectedCoordinatorCertPem?: string;
}

const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;
const REGISTER_RETRY_MIN_MS = 1000;
const REGISTER_RETRY_MAX_MS = 30000;

/**
 * Close codes the coordinator uses to refuse a node permanently. A socket that
 * closes with one of these must not be retried: the refusal will not change.
 */
const TERMINAL_CLOSE_CODES = new Set([4003]);

/**
 * How long a tools injection waits for the coordinator's verdict before
 * giving up. Deliberately longer than the beacon's own ack window so that the
 * beacon's answer normally wins the race; this only fires when the
 * coordinator itself goes quiet.
 */
const INJECT_ACK_TIMEOUT_MS = 8000;

/**
 * In-flight tools injections awaiting a coordinator verdict, keyed by the
 * injection id we sent. Populated by `injectTools`, drained by the
 * `inject`-response branch of the socket handler.
 */
const pendingInjectAcks = new Map<string, (applied: boolean) => void>();

export async function createExtensionNode(
  opts: CreateExtensionNodeOptions
): Promise<ExtensionNode> {
  const host = opts.host ?? '127.0.0.1';
  const identity = await loadOrCreateIdentity(
    opts.id,
    opts.dataDir,
    'node-identity.json'
  );
  const pinnedCertPem =
    opts.expectedCoordinatorCertPem ??
    (await loadCoordinatorTrust(opts.dataDir))?.tlsCertPem;

  // ADR 333: a session key is the wire credential for an HTTPS coordinator
  // link. The holder is created up-front (empty) and filled by issueSessionKey
  // below, before the first registration and before the reverse-channel
  // socket opens (D6). Both presentation paths (the pinned fetch and the WS
  // options in connect()) read the holder's `current` object per request, so
  // a reissue presents without re-wiring. On plain HTTP the node claims its
  // id instead (ADR 257) and no key is issued.
  const certless = !opts.coordinatorUrl.startsWith('https:');
  const sessionKeys = createSessionKeyHolder({
    nodeId: opts.id,
    identity,
    issue: async (csrPem, sig, timestamp) => {
      const res = await cfetch(
        `${opts.coordinatorUrl}/api/beacons/trust/issue`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nodeId: opts.id,
            timestamp,
            csrPem,
            sig,
            profile: 'session',
          }),
        }
      );
      if (!res.ok) {
        return undefined;
      }
      return (await res.json()) as { certPem: string; notAfter: number };
    },
  });
  const cfetch = createCoordinatorFetch(
    opts.coordinatorUrl,
    pinnedCertPem,
    certless ? undefined : sessionKeys.current,
    opts.requestTimeoutMs,
    () => void sessionKeys.reissue()
  );
  if (!certless) {
    await sessionKeys.start();
  }

  let manifest: DroneExtensionManifest = {
    protocolVersion: EXTENSION_PROTOCOL_VERSION,
    capabilities: opts.capabilities,
    bundles: [],
  };

  let ws: WebSocket | null = null;
  let stopped = false;
  let attempts = 0;
  let admitted = false;
  let policyCloseLogged = false;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let registerAttempts = 0;
  let registerTimer: NodeJS.Timeout | null = null;

  const register = async (): Promise<void> => {
    const res = await cfetch(`${opts.coordinatorUrl}/api/beacons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: opts.id,
        name: opts.name,
        host,
        publicKey: identity.publicKey,
        fingerprintConfirmed: false,
        extension: { protocolVersion: EXTENSION_PROTOCOL_VERSION },
      }),
    });
    if (!res.ok) {
      throw new Error(
        `Failed to register extension node: ${res.status} ${await res.text()}`
      );
    }
  };

  const send = (frame: unknown): void => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  };

  const dispatchCommand = async (msg: {
    id: string;
    command: string;
    payload?: Record<string, unknown>;
  }): Promise<void> => {
    let ok = true;
    let status: number | undefined;
    let body: unknown;
    try {
      const payload = msg.payload ?? {};
      const action = payload.action as string | undefined;
      const params = payload.params;
      const ctx: InvokeCtx = {
        caller: (payload.caller as 'ui' | 'agent') ?? 'ui',
        sessionId: payload.sessionId as string | undefined,
      };
      if (msg.command === 'invokeAction') {
        if (!opts.handlers?.onInvokeAction || !action) {
          status = 404;
          ok = false;
          body = { error: 'Unknown action' };
        } else {
          const result = await opts.handlers.onInvokeAction(
            action,
            params,
            ctx
          );
          ({ ok, status = ok ? 200 : 502, body } = result);
        }
      } else if (msg.command === 'invokeTool') {
        if (!opts.handlers?.onInvokeTool || !action) {
          status = 404;
          ok = false;
          body = { error: 'Unknown tool' };
        } else {
          const result = await opts.handlers.onInvokeTool(action, params, ctx);
          ({ ok, status = ok ? 200 : 502, body } = result);
        }
      } else {
        status = 400;
        ok = false;
        body = { error: `Unknown command: ${msg.command}` };
      }
    } catch (err) {
      status = 500;
      ok = false;
      body = { error: err instanceof Error ? err.message : 'Unknown error' };
    }
    send({ type: 'response', id: msg.id, ok, status, body });
  };

  const dispatchEvent = (msg: {
    event: 'sessionStarted' | 'sessionEnded';
    session: unknown;
  }): void => {
    try {
      if (msg.event === 'sessionStarted' && opts.handlers?.onSessionStarted) {
        void opts.handlers.onSessionStarted(
          msg.session as DroneSessionSnapshot
        );
      } else if (
        msg.event === 'sessionEnded' &&
        opts.handlers?.onSessionEnded
      ) {
        void opts.handlers.onSessionEnded(
          msg.session as DroneSessionEndedEvent
        );
      }
    } catch (err) {
      logger.warn(`Extension event handler failed: ${err}`);
    }
  };

  const connect = (): void => {
    if (stopped) return;
    const wsUrl = opts.coordinatorUrl.replace(/^http/, 'ws') + '/ws/beacon';
    const target = certless
      ? `${wsUrl}?beaconId=${encodeURIComponent(opts.id)}`
      : wsUrl;
    const wsOptions: WebSocket.ClientOptions = certless
      ? { headers: { 'x-node-id': opts.id } }
      : {
          // The coordinator cert is self-signed, so it is its own root: pinning
          // the exact PEM as `ca` validates the peer, and no other certificate
          // chains to it.
          ca: pinnedCertPem,
          checkServerIdentity: () => undefined as unknown as boolean,
        };
    // The session-key holder starts empty and is filled after issuance, so
    // present a client cert only once one exists (ADR 333).
    if (
      !certless &&
      sessionKeys.current.certPem &&
      sessionKeys.current.keyPem
    ) {
      wsOptions.cert = sessionKeys.current.certPem;
      wsOptions.key = sessionKeys.current.keyPem;
    }
    try {
      ws = new WebSocket(target, wsOptions);
    } catch (err) {
      logger.warn(`Extension node WS connect failed: ${err}`);
      scheduleReconnect();
      return;
    }

    ws.on('open', () => {
      logger.info(`Extension node ${opts.id} socket open, awaiting admission`);
      send({ type: 'manifest', ...manifest });
    });

    ws.on('message', data => {
      let msg: { type: string } & Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'event' && !admitted) {
        admitted = true;
        attempts = 0;
        policyCloseLogged = false;
        logger.info(`Extension node ${opts.id} admitted to coordinator`);
      }
      if (msg.type === 'command') {
        void dispatchCommand(
          msg as unknown as {
            id: string;
            command: string;
            payload?: Record<string, unknown>;
          }
        );
      } else if (msg.type === 'injectResult') {
        // The coordinator's verdict on a tools injection we sent. Drains the
        // resolver installed by `injectTools`, which is what lets a caller
        // wait for the tools to be *live* rather than merely sent.
        const payload = msg.payload as
          { id?: string; applied?: boolean } | undefined;
        const settle = payload?.id
          ? pendingInjectAcks.get(payload.id)
          : undefined;
        // `payload.id` is coordinator-controlled, so confirm the lookup
        // produced a function before invoking it.
        if (typeof settle === 'function') {
          settle(payload?.applied === true);
        }
      } else if (msg.type === 'event') {
        dispatchEvent(
          msg as unknown as {
            event: 'sessionStarted' | 'sessionEnded';
            session: unknown;
          }
        );
      } else if (msg.type === 'error') {
        logger.warn(
          `Extension node ${opts.id} received error frame: ${String(msg.code)} ${String(msg.message)}`
        );
      }
    });

    ws.on('close', (code: number, reason: Buffer) => {
      ws = null;
      const wasAdmitted = admitted;
      admitted = false;
      if (TERMINAL_CLOSE_CODES.has(code)) {
        logger.warn(
          `Extension node ${opts.id} was rejected terminally by the coordinator (close code ${code}): ${reason?.toString() ?? ''}; not retrying`
        );
        return;
      }
      if (
        !wasAdmitted &&
        (code === 4001 || code === 4002) &&
        !policyCloseLogged
      ) {
        logger.warn(
          `Extension node ${opts.id} was not admitted by the coordinator (close code ${code}); retrying with backoff`
        );
        policyCloseLogged = true;
      }
      if (wasAdmitted) {
        attempts = 0;
      }
      scheduleReconnect();
    });

    ws.on('error', err => {
      logger.warn(`Extension node WS error: ${err.message}`);
    });
  };

  const scheduleReconnect = (): void => {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(RECONNECT_MIN_MS * 2 ** attempts, RECONNECT_MAX_MS);
    attempts++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const scheduleRegisterRetry = (): void => {
    if (stopped || registerTimer) return;
    const delay = Math.min(
      REGISTER_RETRY_MIN_MS * 2 ** registerAttempts,
      REGISTER_RETRY_MAX_MS
    );
    registerAttempts++;
    registerTimer = setTimeout(() => {
      registerTimer = null;
      void tryRegister();
    }, delay);
  };

  const tryRegister = async (): Promise<void> => {
    if (stopped) return;
    try {
      await register();
      registerAttempts = 0;
      connect();
    } catch (err) {
      logger.warn(`Extension node registration failed: ${err}`);
      scheduleRegisterRetry();
    }
  };

  if (opts.awaitRegistration === false) {
    void tryRegister();
  } else {
    try {
      await register();
      connect();
    } catch (err) {
      logger.warn(`Extension node registration failed: ${err}`);
      connect();
      scheduleRegisterRetry();
    }
  }

  return {
    getFetch() {
      return cfetch;
    },
    injectFragment(input) {
      send({
        type: 'inject',
        id: input.id,
        target: input.target,
        kind: 'fragment',
        content: input.content,
        phase: input.phase ?? 'header',
        ttlMs: input.ttlMs,
      });
    },
    injectReminder(input) {
      send({
        type: 'inject',
        id: input.id,
        target: input.target,
        kind: 'reminder',
        content: input.content,
      });
    },
    injectTools(input) {
      const id = `tools:${Date.now()}`;
      return new Promise<{ applied: boolean }>(resolve => {
        const settle = (applied: boolean): void => {
          clearTimeout(timer);
          pendingInjectAcks.delete(id);
          resolve({ applied });
        };
        // Slightly longer than the beacon's own ack window, so the beacon's
        // verdict normally wins the race and this only fires if the
        // coordinator itself goes quiet.
        const timer = setTimeout(() => settle(false), INJECT_ACK_TIMEOUT_MS);
        timer.unref?.();
        pendingInjectAcks.set(id, settle);
        send({
          type: 'inject',
          id,
          target: input.target,
          kind: 'tools',
          tools: input.capabilities.map(capability => ({ capability })),
        });
      });
    },
    removeInjection(input) {
      send({
        type: 'inject-remove',
        target: input.target,
        kind: input.kind,
        injectionId: input.injectionId,
        tools: input.tools?.map(capability => ({ capability })),
      });
    },
    declareManifest(next) {
      manifest = next;
      send({ type: 'manifest', ...manifest });
    },
    async uploadBundle(input) {
      const certless = !opts.coordinatorUrl.startsWith('https:');
      const res = await cfetch(
        `${opts.coordinatorUrl}/api/extensions/bundles/${encodeURIComponent(input.name)}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            // On the unencrypted web port there is no client certificate, so
            // the node claims its id (ADR 257).
            ...(certless ? { 'x-node-id': opts.id } : {}),
          },
          body: JSON.stringify({ version: input.version, files: input.files }),
        }
      );
      if (!res.ok) {
        throw new Error(
          `Bundle upload failed: ${res.status} ${await res.text()}`
        );
      }
      return (await res.json()) as { hash: string };
    },
    async stop() {
      stopped = true;
      sessionKeys.stop();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (registerTimer) {
        clearTimeout(registerTimer);
        registerTimer = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // best-effort
        }
        ws = null;
      }
    },
  };
}
