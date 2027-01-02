import { spawn } from 'node:child_process';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  DroneElicitation,
  DroneLogger,
  DroneMcpOAuthConfig,
} from 'drone-core';
import {
  startMcpCallbackServer,
  type McpCallbackServer,
} from './callback-server.js';
import { readMcpAuthRecord } from './credentials.js';
import { createMcpOAuthProvider } from './provider.js';

const AUTHORIZE_TIMEOUT_MS = 5 * 60 * 1000;
const PORT_RANGE_START = 38000;
const PORT_RANGE_SIZE = 1000;
const CLIENT_VERSION = '0.1.0';

export type OAuthFetch = (
  url: string | URL,
  init?: RequestInit
) => Promise<Response>;

export type AuthorizeResult =
  { status: 'authorized' } | { status: 'redirect'; authorizationUrl: string };

function derivePort(serverId: string): number {
  let hash = 0;
  for (let i = 0; i < serverId.length; i += 1) {
    hash = (hash * 31 + serverId.charCodeAt(i)) >>> 0;
  }
  return PORT_RANGE_START + (hash % PORT_RANGE_SIZE);
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

/**
 * Derive the redirect base, bind address, and port from
 * `DRONE_OAUTH_CALLBACK_URI_BASE`, or from a stable per-server derived port.
 * A base with no explicit port starts no listener (paste-back only).
 */
export function resolveRedirectBase(input: {
  serverId: string;
  configuredPort?: number;
}):
  | { base: string; bindHost: string; port: number; warning?: string }
  | { base: string; pasteBackOnly: true; warning?: string } {
  const envBase = process.env.DRONE_OAUTH_CALLBACK_URI_BASE?.trim();
  if (envBase) {
    const url = new URL(envBase);
    const explicitPort = url.port ? Number(url.port) : undefined;
    const loopback = isLoopbackHost(url.hostname);
    const warning =
      url.protocol === 'http:' && !loopback
        ? `DRONE_OAUTH_CALLBACK_URI_BASE uses http:// with non-loopback host ` +
          `${url.hostname}; the OAuth redirect will be sent in clear text.`
        : undefined;
    if (!explicitPort) {
      return { base: url.origin, pasteBackOnly: true, warning };
    }
    return {
      base: url.origin,
      bindHost: loopback ? '127.0.0.1' : '0.0.0.0',
      port: explicitPort,
      warning,
    };
  }
  const port = input.configuredPort ?? derivePort(input.serverId);
  return { base: `http://127.0.0.1:${port}`, bindHost: '127.0.0.1', port };
}

export function createOAuthFetch(): OAuthFetch {
  return (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set('User-Agent', `drone-agent/${CLIENT_VERSION}`);
    headers.set('Accept', 'application/json');
    return fetch(url, { ...init, headers });
  };
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Best-effort: the URL is printed for manual opening.
  }
}

async function finishAuthorization(input: {
  serverId: string;
  serverUrl: string;
  oauthConfig: DroneMcpOAuthConfig;
  callbackUrl: string;
  fetchFn: OAuthFetch;
}): Promise<AuthorizeResult> {
  const parsed = new URL(input.callbackUrl);
  const code = parsed.searchParams.get('code');
  const state = parsed.searchParams.get('state');
  if (!code) {
    throw new Error(
      `MCP OAuth callback URL for ${input.serverId} has no code parameter.`
    );
  }
  const record = await readMcpAuthRecord(input.serverId);
  if (!record?.pending?.state || state !== record.pending.state) {
    throw new Error(
      `MCP OAuth state mismatch for ${input.serverId}; refusing to exchange the code.`
    );
  }
  let authorizationUrl: URL | undefined;
  const provider = createMcpOAuthProvider({
    serverId: input.serverId,
    serverUrl: input.serverUrl,
    clientName: 'drone-agent',
    redirectUrl: record.pending.redirectUri,
    scopes: input.oauthConfig.scopes,
    resourceIndicator: input.oauthConfig.resourceIndicator,
    onRedirect: url => {
      authorizationUrl = url;
    },
  });
  const result = await auth(provider, {
    serverUrl: input.serverUrl,
    authorizationCode: code,
    fetchFn: input.fetchFn,
  });
  if (result === 'AUTHORIZED') {
    return { status: 'authorized' };
  }
  if (!authorizationUrl) {
    throw new Error(
      `MCP OAuth exchange for ${input.serverId} did not complete.`
    );
  }
  return { status: 'redirect', authorizationUrl: authorizationUrl.toString() };
}

type RaceOutcome = { kind: 'callback' | 'paste' | 'timeout'; url?: string };

async function raceCallback(input: {
  listener: McpCallbackServer;
  elicitation?: DroneElicitation;
  authorizationUrl: string;
}): Promise<string | undefined> {
  const listenerPromise: Promise<RaceOutcome> = input.listener.result
    .then(r => ({ kind: 'callback' as const, url: r.rawUrl }))
    .catch(() => new Promise<RaceOutcome>(() => {}));

  const elicitationPromise: Promise<RaceOutcome> = input.elicitation
    ? input.elicitation
        .ask([
          {
            id: 'callbackUrl',
            prompt:
              `Open this URL to authorize ${'the MCP server'}, then paste the ` +
              `full redirect URL from the browser address bar:\n` +
              input.authorizationUrl,
            freeform: true,
          },
        ])
        .then(answers => {
          const value = answers.callbackUrl?.trim();
          if (!value) return new Promise<RaceOutcome>(() => {});
          return { kind: 'paste' as const, url: value };
        })
    : new Promise<RaceOutcome>(() => {});

  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<RaceOutcome>(resolve => {
    timer = setTimeout(
      () => resolve({ kind: 'timeout' }),
      AUTHORIZE_TIMEOUT_MS
    );
  });

  try {
    const outcome = await Promise.race([
      listenerPromise,
      elicitationPromise,
      timeoutPromise,
    ]);
    return outcome.kind === 'timeout' ? undefined : outcome.url;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run one step of the MCP OAuth authorization flow.
 *
 * With no `callbackUrl`, this discovers, registers, opens a loopback listener,
 * and (when an elicitation capability exists) races a pasted callback URL
 * against it. With a `callbackUrl`, it validates the `state` and exchanges the
 * code for a token. The tool is resumable across two calls.
 */
export async function runMcpAuthorize(input: {
  serverId: string;
  serverUrl: string;
  oauthConfig: DroneMcpOAuthConfig;
  callbackUrl?: string;
  elicitation?: DroneElicitation;
  logger: DroneLogger;
}): Promise<AuthorizeResult> {
  const fetchFn = createOAuthFetch();

  if (input.callbackUrl) {
    return finishAuthorization({
      serverId: input.serverId,
      serverUrl: input.serverUrl,
      oauthConfig: input.oauthConfig,
      callbackUrl: input.callbackUrl,
      fetchFn,
    });
  }

  const resolved = resolveRedirectBase({
    serverId: input.serverId,
    configuredPort: input.oauthConfig.callbackPort,
  });
  if (resolved.warning) input.logger.warn(resolved.warning);
  const redirectUrl = new URL('/callback', resolved.base).toString();

  let authorizationUrl: URL | undefined;
  const provider = createMcpOAuthProvider({
    serverId: input.serverId,
    serverUrl: input.serverUrl,
    clientName: 'drone-agent',
    redirectUrl,
    scopes: input.oauthConfig.scopes,
    resourceIndicator: input.oauthConfig.resourceIndicator,
    onRedirect: url => {
      authorizationUrl = url;
    },
  });

  const phase1 = await auth(provider, {
    serverUrl: input.serverUrl,
    fetchFn,
  });
  if (phase1 === 'AUTHORIZED') {
    return { status: 'authorized' };
  }
  if (!authorizationUrl) {
    throw new Error(
      `MCP OAuth flow for ${input.serverId} did not produce an authorization URL.`
    );
  }

  if ('pasteBackOnly' in resolved) {
    return {
      status: 'redirect',
      authorizationUrl: authorizationUrl.toString(),
    };
  }

  const pendingState = (await readMcpAuthRecord(input.serverId))?.pending
    ?.state;
  if (!pendingState) {
    return {
      status: 'redirect',
      authorizationUrl: authorizationUrl.toString(),
    };
  }

  const listener = await startMcpCallbackServer({
    bindHost: resolved.bindHost,
    port: resolved.port,
    expectedState: pendingState,
    timeoutMs: AUTHORIZE_TIMEOUT_MS,
    logger: input.logger,
  });

  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    openBrowser(authorizationUrl.toString());
  }

  try {
    const callbackUrl = await raceCallback({
      listener,
      elicitation: input.elicitation,
      authorizationUrl: authorizationUrl.toString(),
    });
    if (!callbackUrl) {
      return {
        status: 'redirect',
        authorizationUrl: authorizationUrl.toString(),
      };
    }
    return finishAuthorization({
      serverId: input.serverId,
      serverUrl: input.serverUrl,
      oauthConfig: input.oauthConfig,
      callbackUrl,
      fetchFn,
    });
  } finally {
    await listener.close();
  }
}
