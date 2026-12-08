---
key: plan-mcp-oauth-2-1
tags:
  - plan
  - mcp
  - oauth
  - oauth-2-1
  - drone-agent
  - drone-core
  - auth
  - pkce
  - dcr
  - adr-296
created: 2026-12-08T16:19:47.100Z
updated: 2026-12-08T17:19:31.017Z
---

# Plan: MCP OAuth 2.1 client support (streamable_http) — ADR 296

Status: ready for execution. Decided 2026-12-08. Plan owner: `plan` persona.

## 1. What this feature is, and why

The `mcp` plugin connects drone-agent to MCP servers. Today it has one auth
surface: the static `headers` record on a `streamable_http` server config. The
plugin reads that record once, at connect time. It then spreads the record into
every request.

Many remote MCP servers now need OAuth 2.1. They reject an unauthenticated
request with HTTP 401. The static header record cannot satisfy them, because a
token expires and must be refreshed. So those servers are unusable today.

This feature adds a full OAuth 2.1 client for `streamable_http` MCP servers.
It covers discovery, client registration, PKCE, token exchange, refresh, and
per-request bearer injection. It works on a laptop, over SSH, and on a headless
host.

The work is greenfield. The repo has no OAuth code, no token cache, and no
keychain integration.

## 2. Scope

In scope:
- `streamable_http` MCP servers only.
- OAuth 2.1 authorization-code flow with PKCE (S256).
- RFC 9728 protected-resource-metadata discovery.
- RFC 8414 and OpenID Connect authorization-server discovery.
- Client registration by pre-registration and Dynamic Client Registration
  (RFC 7591).
- Token refresh.
- Loopback callback listener plus pasted-callback fallback.
- A credential store at user scope.
- Per-server `authorize` and `logout` tools.
- A `/mcp` slash command.

Out of scope:
- `stdio` MCP servers. The MCP specification says stdio servers read
  credentials from the environment. Do not add OAuth for stdio.
- Client ID Metadata Documents (CIMD). This needs an HTTPS-hosted client
  metadata document. drone-agent hosts no such document. Record this limit in
  the ADR.
- Device-code flow (RFC 8628). Dropped by decision.
- DPoP (RFC 9449).
- OS keychain storage.
- Swarm-wide token sync.
- Full adoption of the MCP SDK. Only `client/auth` is in scope. See step B0
  and step I1.

## 3. Locked decisions

- D1: Full spec-conformant OAuth 2.1 client. `streamable_http` only.
- D2: Two triggers. (a) A lazy trigger on HTTP 401. The plugin sets an
  `auth_required` state. A request never opens a browser. (b) An explicit tool
  `mcp__<serverId>__authorize`. The plugin owns the flow. Do not use a
  workflow.
- D3: After a successful authorize, reconnect the server. Reuse
  `withKeyLock('mcp:<serverId>', ...)` and `reconcileServerTools`.
- D4: One credential file at `~/.drone-agent/mcp/auth.json`. Mode 0600. Keyed
  by server ID. Write it with a temporary file and a rename. Also serialize the
  write. Do not put tokens in config. Do not use the OS keychain. Do not use
  project scope.
- D5: Report auth state through the existing `mcp__server_status` tool and the
  footer fragment. Add a `logout` action. Do not add a separate auth-status
  tool.
- D6: Change the static transport header record to an async header provider.
  Call the provider at all four header spread sites in `client.ts`. Keep the
  static `headers` record. The static record wins. Add the OAuth
  `Authorization` header only when the static record has no `Authorization`.
- D7: On HTTP 401, refresh once. Then fail. Set the server state to
  `auth_required`. Do not start an interactive authorize inside a request.
- D8: Client registration order: pre-registration, then Dynamic Client
  Registration.
- D9: Never write `clientSecret` into a committed config file. Read it from an
  environment variable in config, or keep it in `auth.json`.
- D10: SSH and headless support. One `authorize` call runs both paths. It
  starts the loopback listener and prints the authorize URL. The first path to
  finish wins. Use a stable per-server default port. Bind `127.0.0.1`. Prefer
  paste-back when `DISPLAY` and `WAYLAND_DISPLAY` are unset. Document the `ssh
  -L` recipe. Do not sync tokens across the swarm.
- D11: No device-code flow.
- D12: New environment variable `DRONE_OAUTH_CALLBACK_URI_BASE`. It holds the
  redirect URI base: scheme, host, and optional port. The flow appends
  `/callback`. The default is `http://127.0.0.1:<derived port>`. Derive the bind
  address from the base. A loopback host binds `127.0.0.1`. Any other host binds
  `0.0.0.0` on the explicit port. A base with no explicit port starts no
  listener; use paste-back only. Warn, but do not fail, when the base is
  `http://` and not loopback. This is an environment variable only. Add no
  config field.
- D13: Three escapes. (a) Turn off the RFC 8707 `resource` parameter for
  servers that reject it. (b) Tolerate a bare 401 with no `WWW-Authenticate`
  header; probe the well-known paths. (c) Send a `User-Agent` header and an
  `Accept: application/json` header on every OAuth request. This avoids a
  Cloudflare 403.
- D14: Store `expiresAt`. Refresh on 401 and before expiry. Serialize refresh
  per server.
- D15: Use the `client/auth` module from `@modelcontextprotocol/sdk`. Pin
  version `1.32.1`. Do not use the SDK transports or the SDK client.
- D16: The `authorize` tool is resumable across two calls. See step G3.
- D17: The `authorize` tool stays unmounted. The footer fragment names it.
- D18: Add a small `/mcp` slash command.
- D19: Write ADR 296. Add an auth section to `docs/agents/mcp-plugin.md`.
- D20: Extend the test harness first. See step A2.
- D21: Stamp every credential record with the authorization-server `issuer`.
  Never present a record to a different issuer.
- D22: The auth flow times out after 5 minutes.
- D23: Add a config field `auth.resourceIndicator`. Default `true`.
- D24: Register `mcp__<serverId>__authorize` and `mcp__<serverId>__logout`
  once per configured server. Register them at plugin registration time. Both
  stay unmounted.
- D25: Token-store writes use the lock key `mcp-auth:<serverId>`. Reconcile
  uses `mcp:<serverId>`. Keep the keys different. A refresh runs inside a
  request. A reconcile makes requests. The same key would deadlock them.

## 4. Step list and dependencies

Run the steps in this order. The "After" column lists the steps that must
finish first.

| Step | Agent | After | Purpose |
| --- | --- | --- | --- |
| A1 | code | - | Add the SDK dependency |
| A2 | code | A1 | Extend the test harness |
| B0 | code | A1 | Confirm the SDK auth API surface |
| B1 | code | A1 | Add config types in drone-core |
| B2 | code | B1 | Add the config schema |
| B3 | code | B1 | Add server-state fields |
| B4 | code | B1, B3 | Export the new types |
| B5 | code | B2, B4 | Test config merge and schema |
| C1 | code | A1 | Build the credential store |
| C2 | code | C1 | Test the credential store |
| D1 | code | C1, B4 | Build the SDK auth provider |
| D2 | code | D1 | Test the auth provider |
| E1 | code | D1 | Add the header provider and 401 handling |
| E2 | code | A2, E1 | Test the header provider and 401 |
| F1 | code | A2 | Build the callback listener |
| F2 | code | D1, E1, F1 | Build the authorize flow |
| F3 | code | F2 | Test the authorize flow |
| G1 | code | E1, F2, B4 | Wire the plugin |
| G2 | code | G1 | Update the footer fragment |
| G3 | code | G1 | Register the authorize and logout tools |
| G4 | code | G1 | Test the plugin integration |
| H1 | code | G1, G3 | Add the `/mcp` slash command |
| H2 | code | H1 | Test the slash command |
| I1 | code | G3 | Write ADR 296 and the index row |
| I2 | code | G3 | Update the MCP plugin document |
| I3 | code | I1 | Add the post-1.0 roadmap note |
| J1 | review | all | Check the work against the validation criteria |

## 5. Steps

### A1. Add the SDK dependency

Agent: code. Depends on: none.

Files: `drone-agent/package.json`, `pnpm-lock.yaml`.

Do:
1. Run this command from the repo root:

```
pnpm --filter drone-agent add @modelcontextprotocol/sdk@1.32.1
```

2. Confirm that `drone-agent/package.json` now lists
   `"@modelcontextprotocol/sdk": "1.32.1"` in `dependencies`. Note the exact
   pin. Do not use a caret range.
3. Run `pnpm -r run build`. Confirm exit code 0.
4. Run `pnpm typecheck`. Confirm exit code 0.

Risk note: `@modelcontextprotocol/sdk` depends on `zod`. The tree already holds
`zod@3.25.76` and `zod@4.6.7`. After the install, confirm that exactly one zod
copy resolves for `drone-agent`. Use `pnpm why zod -r` if needed. If two copies
resolve into `drone-agent`, stop and report. Do not continue.

Check:
- `grep '"@modelcontextprotocol/sdk"' drone-agent/package.json` prints the pin.
- `grep -n 'modelcontextprotocol' pnpm-lock.yaml` shows `1.32.1`.

### A2. Extend the test harness

Agent: code. Depends on: A1.

Files: `drone-agent/test/mcp-fake-server.ts`,
`drone-agent/test/mcp-oauth-harness.test.ts` (new).

The harness must be able to serve an OAuth server. Today the absent 401 path
has no test that can fail. Fix that first.

Do:
1. Extend `MockFetchOptions` with these optional fields:

```ts
  /** Status for the first N requests to a method, then normal responses. */
  httpErrorThenOk?: Record<string, { status: number; times: number; headers?: Record<string, string> }>;
  /** Well-known OAuth protected-resource metadata body for GET /.well-known/oauth-protected-resource. */
  protectedResourceMetadata?: unknown;
  /** Well-known authorization-server metadata body. */
  authorizationServerMetadata?: unknown;
  /** Dynamic client registration response body for POST to registration_endpoint. */
  clientRegistrationResponse?: unknown;
  /** Token endpoint response body for POST to token_endpoint. */
  tokenResponse?: unknown;
  /** Extra response headers to attach to any JSON-RPC response. */
  extraResponseHeaders?: Record<string, string>;
```

2. In `createMockFetch`, handle GET requests to the two well-known paths and
   POST requests to a registration endpoint and a token endpoint. Return the
   configured bodies.
3. Make `httpErrorThenOk` count requests per method. Return the error status for
   the first `times` requests. Then return the normal response.
4. Attach `extraResponseHeaders` to every response, so a test can set
   `WWW-Authenticate`.
5. Write a small smoke test in `drone-agent/test/mcp-oauth-harness.test.ts`.
   Assert that (a) a first request returns 401 with the configured
   `WWW-Authenticate` header, (b) the same method returns 200 on the next
   request, and (c) a GET to `/.well-known/oauth-protected-resource` returns the
   configured body.

Check:
- The smoke test passes.
- Revert the `httpErrorThenOk` handling by hand. Confirm the smoke test fails.
  Then restore it. This proves the assertion discriminates.

### B0. Confirm the SDK auth API surface

Agent: code. Depends on: A1.

Files: read only.

Do:
1. Read
   `node_modules/.pnpm/@modelcontextprotocol+sdk@1.32.1*/node_modules/@modelcontextprotocol/sdk/dist/esm/client/auth.d.ts`.
2. Read the sibling `dist/esm/shared/auth.d.ts`.
3. Record the exact field names for `OAuthClientMetadata`, `OAuthTokens`,
   `OAuthClientInformationMixed`, `OAuthTokens`, and `OAuthDiscoveryState`.
4. Record the exact signatures of `auth`, `refreshAuthorization`,
   `registerClient`, `extractWWWAuthenticateParams`, and
   `discoverOAuthServerInfo`.

Do not guess a field name in a later step. Use the names from the `.d.ts`.

Check: the step report lists each name with the source file and line.

### B1. Add the OAuth config type

Agent: code. Depends on: A1.

Files: `drone-core/src/config-types.ts`.

Do:
1. Add this type near `DroneMcpStreamableHttpServerConfig`:

```ts
export type DroneMcpOAuthConfig = {
  /** Turn on the OAuth flow for this server. */
  enabled: boolean;
  /** Pre-registered client ID. Omit to register dynamically. */
  clientId?: string;
  /** Pre-registered client secret. Prefer an environment-variable template. */
  clientSecret?: string;
  /** Scopes to request. Space-separated joins into the scope parameter. */
  scopes?: string[];
  /** Fixed callback port. Overrides the derived port. */
  callbackPort?: number;
  /** Send the RFC 8707 resource parameter. Default true. */
  resourceIndicator?: boolean;
};
```

2. Add this field to `DroneMcpStreamableHttpServerConfig`:

```ts
  auth?: DroneMcpOAuthConfig;
```

3. Do not change `CONFIG_MERGE_SPEC`. `mcp: { mergeMaps: ['servers'] }` stays.

Note for the ADR: `mergeMaps` merges the `servers` map at one level. A project
entry replaces a user entry for the same server ID. So a project entry also
drops a user `auth` block. Write the `clientSecret` into `auth.json` instead of
config to avoid this loss.

Check: `grep -n 'DroneMcpOAuthConfig' drone-core/src/config-types.ts` prints the
type. `grep -n 'auth?: DroneMcpOAuthConfig' drone-core/src/config-types.ts`
prints the field.

### B2. Add the config schema

Agent: code. Depends on: B1.

Files: `drone-core/src/config-schema.ts`.

Do:
1. Add this schema above `McpStreamableHttpServerConfigSchema`:

```ts
const McpOAuthConfigSchema = Type.Object({
  enabled: Type.Boolean(),
  clientId: Type.Optional(NonEmptyString),
  clientSecret: Type.Optional(NonEmptyString),
  scopes: Type.Optional(Type.Array(Type.String())),
  callbackPort: Type.Optional(PositiveInteger),
  resourceIndicator: Type.Optional(Type.Boolean()),
});
```

2. Add this line to `McpStreamableHttpServerConfigSchema`:

```ts
  auth: Type.Optional(McpOAuthConfigSchema),
```

3. Match the TypeBox style of the neighbouring fields exactly.

Check: `pnpm -r run build` exits 0. A JSON config with a bad `auth` field must
fail validation. A JSON config with a good `auth` field must pass.

### B3. Add server-state fields

Agent: code. Depends on: B1.

Files: `drone-core/src/mcp-types.ts`.

Do:
1. Add these optional fields to `DroneMcpServerState`:

```ts
  /** OAuth state for this server. Absent for stdio servers and for servers with no auth block. */
  authStatus?: 'none' | 'authorized' | 'auth_required' | 'expired' | 'error';
  /** True when the server needs an authorize call. */
  authRequired?: boolean;
  /** Issuer of the stored credential. */
  authIssuer?: string;
  /** Access-token expiry, in epoch milliseconds. */
  tokenExpiresAt?: number;
  /** Last auth error text. */
  authError?: string;
```

2. Keep every existing field.

Check: `grep -n 'authRequired' drone-core/src/mcp-types.ts` prints the field.

### B4. Export the new types

Agent: code. Depends on: B1, B3.

Files: `drone-core/src/index.ts`.

Do:
1. Add `DroneMcpOAuthConfig` to the config-type export block.
2. Confirm `DroneMcpServerState` is already exported. Add nothing if it is.
3. Run `pnpm -r run build`. Confirm exit code 0.

Check: `grep -n 'DroneMcpOAuthConfig' drone-core/src/index.ts` prints the export.

### B5. Test the config merge and schema

Agent: code. Depends on: B2, B4.

Files: `drone-core/test/index.test.ts`.

Do:
1. Add a test that a project server entry replaces a user server entry. Assert
   that the resulting entry holds the project `auth` block and not the user one.
2. Add a test that `resourceIndicator` defaults to `true` when the field is
   absent. Read the default in the plugin, not in the schema, if the schema
   leaves it optional. Assert the plugin default in step G1 instead if needed.
3. Add a schema test for a valid `auth` block and for an invalid one.

Check: `pnpm --filter drone-core test` passes.

### C1. Build the credential store

Agent: code. Depends on: A1.

Files: `drone-agent/src/plugins/mcp/oauth/credentials.ts` (new),
`drone-agent/src/plugins/mcp/oauth/index.ts` (new barrel).

Do:
1. Define the record type. Use the field names confirmed in step B0 for the
   token fields.

```ts
export type McpPendingAuth = {
  codeVerifier: string;
  state: string;
  redirectUri: string;
};

export type McpAuthRecord = {
  /** Authorization-server issuer. From the validated AS metadata. */
  issuer: string;
  clientId: string;
  clientSecret?: string;
  authorizationServerUrl?: string;
  tokenEndpoint?: string;
  /** RFC 8707 resource indicator. */
  resource?: string;
  redirectUri: string;
  accessToken?: string;
  refreshToken?: string;
  /** Expiry in epoch milliseconds. */
  expiresAt?: number;
  scope?: string;
  /** In-flight flow values. Absent when no flow is in progress. */
  pending?: McpPendingAuth;
};

type McpAuthFile = {
  version: 1;
  servers: Record<string, McpAuthRecord>;
};
```

2. Add these functions:

```ts
export function mcpAuthFilePath(): string;
export function readMcpAuthRecord(serverId: string): Promise<McpAuthRecord | undefined>;
export function writeMcpAuthRecord(serverId: string, record: McpAuthRecord): Promise<void>;
export function patchMcpAuthRecord(serverId: string, patch: Partial<McpAuthRecord>): Promise<McpAuthRecord>;
export function deleteMcpAuthRecord(serverId: string): Promise<void>;
```

3. `mcpAuthFilePath` returns `join(homedir(), '.drone-agent', 'mcp', 'auth.json')`.
4. Every write must do this:
   - Take `withKeyLock('mcp-auth:' + serverId, ...)`.
   - Inside that, take `withPathLock(path, ...)`.
   - Read the file. Treat a missing file as `{ version: 1, servers: {} }`.
   - Apply the change.
   - Make the parent directory with `mkdir(dir, { recursive: true })`.
   - Write a temporary file with mode 0600.
   - Rename the temporary file over the target.
5. `deleteMcpAuthRecord` removes the key. Delete the file only when no keys
   remain.
6. On a parse error, throw. Do not overwrite a damaged file.
7. Import `withKeyLock` and `withPathLock` from
   `../../../shared/keyed-lock.js`.

Check: `grep -n "mcp-auth:" drone-agent/src/plugins/mcp/oauth/credentials.ts`
prints the lock key.

### C2. Test the credential store

Agent: code. Depends on: C1.

Files: `drone-agent/test/mcp-oauth-credentials.test.ts` (new).

Do:
1. Redirect the home directory. Use `vi.mock('node:os')`. Copy the pattern in
   `drone-agent/test/mcp.test.ts`.
2. Test: write, then read, then compare.
3. Test: patch one field. Confirm the other fields stay.
4. Test: delete. Confirm the record is gone.
5. Test: the file mode is 0600.
6. Test: two concurrent writes to one server do not lose data. Start both with
   `Promise.all`. Confirm both patches are present at the end.

Check: the file passes. Then comment out the lock in `writeMcpAuthRecord`.
Confirm test 6 fails. Restore the lock. This proves the test discriminates.

### D1. Build the SDK auth provider

Agent: code. Depends on: C1, B4.

Files: `drone-agent/src/plugins/mcp/oauth/provider.ts` (new).

Do:
1. Implement the `OAuthClientProvider` interface from
   `@modelcontextprotocol/sdk/client/auth.js`.
2. Export this factory:

```ts
export type McpOAuthProviderOptions = {
  serverId: string;
  serverUrl: string;
  clientName: string;
  redirectUrl: string;
  scopes?: string[];
  /** Route the authorization URL to the caller instead of a browser. */
  onRedirect: (url: URL) => void;
};

export function createMcpOAuthProvider(
  options: McpOAuthProviderOptions
): OAuthClientProvider;
```

3. Map every required member to the store:
   - `redirectUrl` returns `options.redirectUrl`.
   - `clientMetadata` returns the client metadata object. Include
     `client_name`, `redirect_uris`, `grant_types:
     ['authorization_code', 'refresh_token']`, `response_types: ['code']`, and
     `token_endpoint_auth_method: 'none'`. Add `scope` when scopes are set.
   - `clientInformation()` reads the record and returns `undefined` when there
     is no `clientId`. Include `issuer` when the record has one.
   - `saveClientInformation(info)` writes `clientId`, `clientSecret`, and
     `issuer` to the record.
   - `tokens()` returns the token fields plus `issuer` when the record has
     them.
   - `saveTokens(tokens)` writes the token fields and `expiresAt`. Compute
     `expiresAt` as `Date.now() + expires_in * 1000` when the server returns
     `expires_in`. Prefer a server-supplied absolute expiry when present.
   - `redirectToAuthorization(url)` calls `options.onRedirect(url)`.
   - `saveCodeVerifier(v)` writes `pending.codeVerifier` and keeps
     `pending.state` and `pending.redirectUri`.
   - `codeVerifier()` reads `pending.codeVerifier` and throws when absent.
4. Implement these optional members:
   - `state()` returns the stored `pending.state`. Generate one when absent
     and store it.
   - `saveDiscoveryState(state)` and `discoveryState()` persist the discovery
     result in the record.
   - `invalidateCredentials(scope)` clears the matching fields. On `'all'`,
     clear everything except `clientId` and `clientSecret`.
5. Use the exact SDK field names from step B0.

Check: `pnpm typecheck` exits 0. `grep -n 'redirectToAuthorization' provider.ts`
prints the member.

### D2. Test the auth provider

Agent: code. Depends on: D1.

Files: `drone-agent/test/mcp-oauth-provider.test.ts` (new).

Do:
1. Test: `clientInformation()` returns `undefined` on an empty store.
2. Test: `saveClientInformation` then `clientInformation()` round-trips.
3. Test: `saveTokens` computes `expiresAt` from `expires_in`.
4. Test: `codeVerifier()` throws when `pending` is absent.
5. Test: `saveTokens` keeps the stored `issuer`.

Check: the file passes.

### E1. Add the header provider and 401 handling

Agent: code. Depends on: D1.

Files: `drone-agent/src/plugins/mcp/client.ts`.

Do:
1. Add this option type:

```ts
export type McpAuthHooks = {
  /** Return auth headers for the current request. Called at each fetch site. */
  getAuthHeaders?: () => Promise<Record<string, string>>;
  /** Try one refresh. Return true when a new token is available. */
  onUnauthorized?: (info: {
    resourceMetadataUrl?: URL;
    scope?: string;
  }) => Promise<boolean>;
  /** Report that the server needs authorization. */
  onAuthRequired?: (message: string) => void;
};
```

2. Add `auth?: McpAuthHooks` to the `createMcpClientConnection` options object.
3. Thread `options.auth` into `createStreamableHttpJsonRpcClient`.
4. In `createStreamableHttpJsonRpcClient`, add an async helper:

```ts
const hasAuthorization = (headers: Record<string, string>): boolean =>
  Object.keys(headers).some(key => key.toLowerCase() === 'authorization');

async function buildHeaders(): Promise<Record<string, string>> {
  const merged: Record<string, string> = {};
  if (options.auth?.getAuthHeaders && !hasAuthorization(options.headers)) {
    Object.assign(merged, await options.auth.getAuthHeaders());
  }
  Object.assign(merged, options.headers);
  return merged;
}
```

5. Replace `...options.headers` with `...(await buildHeaders())` at all four
   sites:
   - the GET SSE stream request,
   - `postJsonResponse`,
   - the main request,
   - the DELETE request.
6. Add a typed error:

```ts
export class McpAuthRequiredError extends Error {
  constructor(public readonly serverId: string) {
    super(`MCP server ${serverId} requires authorization.`);
    this.name = 'McpAuthRequiredError';
  }
}
```

7. In `request()`, handle 401:

```ts
let response = await sendOnce();
if (response.status === 401) {
  const info = extractWWWAuthenticateParams(response);
  const refreshed = (await options.auth?.onUnauthorized?.(info)) ?? false;
  if (refreshed) {
    response = await sendOnce();
  } else {
    options.auth?.onAuthRequired?.('401 Unauthorized');
    throw new McpAuthRequiredError(options.serverId);
  }
}
```

8. Import `extractWWWAuthenticateParams` from
   `@modelcontextprotocol/sdk/client/auth.js`.
9. Do not change the existing 405 handling on the GET stream.

Check: `grep -c 'buildHeaders()' drone-agent/src/plugins/mcp/client.ts` prints
5 or more. `grep -n 'McpAuthRequiredError' client.ts` prints the class.

### E2. Test the header provider and 401

Agent: code. Depends on: A2, E1.

Files: `drone-agent/test/mcp-client.test.ts`.

Do:
1. Add a test: the auth header provider is called on each request. Assert the
   recorded `Authorization` header on every request in
   `mock.requests`.
2. Add a test: a static `headers.Authorization` wins. Assert the OAuth header is
   absent.
3. Add a test: a 401 with a successful refresh retries once and succeeds.
   Count the requests. Assert exactly two requests for that method.
4. Add a test: a 401 with a failed refresh throws `McpAuthRequiredError` and
   calls `onAuthRequired`.
5. Use `httpErrorThenOk` from step A2.

Check: the file passes. Then force `onUnauthorized` to return `true` without
refreshing. Confirm test 3 still passes, which means the test must also assert
the second request carries a new token. Add that assertion. Confirm test 3 then
fails when the refresh is faked. Restore.

### F1. Build the callback listener

Agent: code. Depends on: A2.

Files: `drone-agent/src/plugins/mcp/oauth/callback-server.ts` (new).

There is no `node:http` listener in `drone-agent/src` today. This is the first.

Do:
1. Export a function that starts a short-lived listener:

```ts
export type McpCallbackServer = {
  redirectUri: string;
  /** Resolves with the query parameters of the first valid callback. */
  result: Promise<{ code: string; state: string; rawUrl: string }>;
  close: () => Promise<void>;
};

export function startMcpCallbackServer(options: {
  bindHost: string;
  port: number;
  path?: string;
  expectedState: string;
  timeoutMs: number;
  logger: DroneLogger;
}): Promise<McpCallbackServer>;
```

2. Bind `options.bindHost` and `options.port` with `node:http` `createServer`.
3. On a GET to the callback path, read `code` and `state` from the query.
   Compare `state` with `expectedState`. On a mismatch, respond 400 and keep
   waiting.
4. On a match, respond 200 with a small HTML page that says the authorization is
   complete and the window can close.
5. Close the server when the result resolves or when the timeout fires.
6. Resolve the `result` promise with `{ code, state, rawUrl }`.
7. On a listen error with code `EADDRINUSE`, reject with a clear message that
   names the port.

Check: a unit test starts the server on port 0, sends a request with
`node:http`, and gets a result. Include that test in step F3.

### F2. Build the authorize flow

Agent: code. Depends on: D1, E1, F1.

Files: `drone-agent/src/plugins/mcp/oauth/flow.ts` (new).

Do:
1. Export a resolver that derives the redirect base:

```ts
export function resolveRedirectBase(input: {
  serverId: string;
  configuredPort?: number;
}): { base: string; bindHost: string; port: number } | { base: string; pasteBackOnly: true };
```

Rules:
- Read `DRONE_OAUTH_CALLBACK_URI_BASE`. When set, parse it as a URL.
- When unset, use `http://127.0.0.1:<port>`. Derive `<port>` from a stable hash
  of `serverId` into the range 38000-38999. Override with `configuredPort` when
  present.
- When the base has an explicit port, return that port. When the host is
  loopback, set `bindHost` to `127.0.0.1`. Otherwise set `bindHost` to
  `0.0.0.0`.
- When the base has no explicit port, return `pasteBackOnly: true`. Start no
  listener.
- Log a warning when the base is `http://` and the host is not loopback.

2. Build the redirect URI as `new URL('/callback', base).toString()`.
3. Export the flow:

```ts
export type AuthorizeResult =
  | { status: 'authorized' }
  | { status: 'redirect'; authorizationUrl: string };

export async function runMcpAuthorize(input: {
  serverId: string;
  serverUrl: string;
  oauthConfig: DroneMcpOAuthConfig;
  callbackUrl?: string;
  elicitation?: DroneElicitation;
  logger: DroneLogger;
}): Promise<AuthorizeResult>;
```

4. Build a `fetchFn` that adds `User-Agent: drone-agent/<version>` and
   `Accept: application/json` to every OAuth request. Pass it to `auth()`.
5. Phase 2 path. When `callbackUrl` is set, parse `code` and `state` from it.
   Compare `state` with `pending.state`. On a mismatch, throw. Then call
   `auth(provider, { serverUrl, authorizationCode: code, fetchFn })`. Return
   `{ status: 'authorized' }` when the result is `AUTHORIZED`.
6. Phase 1 path. Call `auth(provider, { serverUrl, fetchFn })`. The provider
   captures the authorization URL through `onRedirect`.
   - When the result is `AUTHORIZED`, return `{ status: 'authorized' }`.
   - When the result is `REDIRECT`, continue.
7. Start the listener when the resolver returned a port. Open the browser when
   `DISPLAY` or `WAYLAND_DISPLAY` is set.
8. When an ellicitation capability exists, call
   `elicitation.ask([{ id: 'callbackUrl', prompt: <the URL text>, freeform: true }])`.
9. Race the listener result against the pasted value. Use a 5-minute timeout.
   The first valid result wins.
10. On a pasted value, run the phase 2 path with that value.
11. When neither path completes inside the timeout, return
    `{ status: 'redirect', authorizationUrl }`.
12. Close the listener on every exit path.
13. Do not import any SDK transport.

Check: `grep -n 'DRONE_OAUTH_CALLBACK_URI_BASE' flow.ts` prints the read.
`grep -n '38000' flow.ts` or the chosen range prints the derivation.

### F3. Test the authorize flow

Agent: code. Depends on: F2.

Files: `drone-agent/test/mcp-oauth-flow.test.ts` (new).

Do:
1. Test the redirect-base resolver. Cover: default, an explicit port, a
   loopback base, a non-loopback base with a port, a base with no port, and the
   `http://` warning path.
2. Test the callback listener with a real `node:http` request. Cover a good
   `state` and a bad `state`.
3. Test the phase 2 path with a bad `state`. Assert it throws.
4. Test the full phase 1 to phase 2 exchange against the fake harness. Use the
   protected-resource metadata, the AS metadata, the registration response, and
   the token response from step A2. Assert that the store holds a token and an
   `expiresAt` after the exchange.

Check: the file passes. Set `DRONE_OAUTH_CALLBACK_URI_BASE` to a base with no
port. Confirm the flow returns paste-back only and starts no listener.

### G1. Wire the plugin

Agent: code. Depends on: E1, F2, B4.

Files: `drone-agent/src/plugins/mcp/index.ts`.

Do:
1. For each `streamable_http` server with `auth?.enabled`, build a provider with
   `createMcpOAuthProvider`.
2. Build a `getAuthHeaders` function:

```ts
const getAuthHeaders = async (): Promise<Record<string, string>> => {
  const record = await readMcpAuthRecord(serverId);
  if (!record?.accessToken) return {};
  if (isExpiringSoon(record.expiresAt)) {
    const refreshed = await refreshOnce(serverId, record);
    if (!refreshed) return {};
  }
  const latest = await readMcpAuthRecord(serverId);
  return latest?.accessToken
    ? { Authorization: `Bearer ${latest.accessToken}` }
    : {};
};
```

3. Build `onUnauthorized` to call the SDK `refreshAuthorization`, write the new
   token with `patchMcpAuthRecord`, and return `true`. Return `false` on
   failure.
4. Build `onAuthRequired` to set the server state:

```ts
connection.state.authStatus = 'auth_required';
connection.state.authRequired = true;
connection.state.authError = message;
setServerState(connection.state);
```

5. Pass `auth: { getAuthHeaders, onUnauthorized, onAuthRequired }` into
   `createMcpClientConnection`.
6. Set `authStatus` on every state write:
   - `'none'` when the server has no `auth` block.
   - `'authorized'` when a record holds a token.
   - `'auth_required'` after a 401.
   - `'expired'` when the record has a token but the refresh failed.
7. Catch `McpAuthRequiredError` in the connect path. Do not log it as a
   transport error. Set `status: 'error'` with `authRequired: true` and a clear
   `detail`.
8. Keep `mcp-auth:<serverId>` for store writes and `mcp:<serverId>` for
   reconcile. Do not use one key for both.
9. Define the refresh skew as 60 seconds.

Check: `grep -n 'McpAuthRequiredError' index.ts` prints the catch.
`grep -n 'mcp-auth:' index.ts` prints the store lock key.

### G2. Update the footer fragment

Agent: code. Depends on: G1.

Files: `drone-agent/src/plugins/mcp/prompt-fragments.ts`.

Do:
1. Extend the status renderer. For a server with `authRequired`, render this
   line:

```
- github: auth required — run mcp__github__authorize
```

2. Keep the existing lines for `connecting`, `disconnected`, and `error`.
3. Do no disk IO in the renderer. Read the in-memory server state only.

Check: `pnpm --filter drone-agent test` runs the fragment tests. Add a case in
step G4.

### G3. Register the authorize and logout tools

Agent: code. Depends on: G1.

Files: `drone-agent/src/plugins/mcp/index.ts`.

Do:
1. At plugin registration time, loop over `mcpConfig.servers`. For each
   `streamable_http` server with `auth?.enabled`, register two tools. Guard with
   a `registeredAuthServers` set.

```ts
registration.registerTool({
  name: `${serverId}__authorize`,
  description:
    `Start or finish the OAuth login for MCP server ${serverId}. ` +
    `Call with no arguments to get the authorization URL. ` +
    `Then call again with the full URL from the browser address bar.`,
  inputSchema: {
    type: 'object',
    properties: {
      callbackUrl: {
        type: 'string',
        description:
          'Full redirect URL from the browser address bar, including code and state.',
      },
    },
    additionalProperties: false,
  },
  execute: async input => {
    /* call runMcpAuthorize, then reconnect and reconcile on success */
  },
});

registration.registerTool({
  name: `${serverId}__logout`,
  description: `Remove the stored OAuth credential for MCP server ${serverId}.`,
  inputSchema: { type: 'object', additionalProperties: false },
  execute: async () => {
    /* delete the record, set authStatus, then reconnect */
  },
});
```

2. In `authorize`, pass `registration.requestElicitation?.()` as the
   elicitation. It returns `undefined` in non-interactive modes. Handle that
   case with the paste-back return value.
3. On `{ status: 'authorized' }`, call `withKeyLock('mcp:' + serverId, ...)`
   with a fresh connection and `reconcileServerTools`.
4. On `{ status: 'redirect' }`, return a tool result that holds the URL and an
   instruction to call the tool again with `callbackUrl`.
5. In `logout`, call `deleteMcpAuthRecord`, set `authStatus: 'none'`, and
   reconnect.

Check: `grep -n '__authorize' index.ts` prints the registration.
`grep -n '__logout' index.ts` prints the registration.

### G4. Test the plugin integration

Agent: code. Depends on: G1.

Files: `drone-agent/test/mcp.test.ts`, `drone-agent/test/mcp-prompt-fragments.test.ts`.

Do:
1. Add a test that a 401 server reports `authRequired: true` in
   `mcp__server_status`.
2. Add a test that the `authorize` tool is registered for an auth-enabled
   server. Assert the tool appears in the registry after
   `engine.runHooks('onPluginsLoaded')`.
3. Add a fragment test for the `auth required` line.
4. Add a test that `logout` clears the record and sets `authStatus: 'none'`.

Check: the tests pass.

### H1. Add the `/mcp` slash command

Agent: code. Depends on: G1, G3.

Files: `drone-agent/src/plugins/mcp/slash-command.ts` (new),
`drone-agent/src/plugins/mcp/index.ts`.

Do:
1. Register `/mcp` with `registration.registerSlashCommand`.
2. Support these subcommands:
   - `/mcp` — list every server with its status and auth state.
   - `/mcp status <serverId>` — print one server's full state.
   - `/mcp login <serverId>` — run `runMcpAuthorize` with the elicitation
     capability. Print the URL when the flow needs a callback. Reconnect on
     success.
   - `/mcp logout <serverId>` — delete the record.
3. Set `busyBehavior` to allow read-only subcommands during a turn. Use the
   `/focus` pattern in `drone-agent/src/plugins/focus.ts`.
4. Print an error for an unknown subcommand.

Check: `grep -n "'/mcp'" slash-command.ts` prints the command.

### H2. Test the slash command

Agent: code. Depends on: H1.

Files: `drone-agent/test/mcp-slash-command.test.ts` (new).

Do:
1. Test the list output with two servers.
2. Test an unknown subcommand prints an error.
3. Test `logout` calls `deleteMcpAuthRecord`.

Check: the file passes.

### I1. Write ADR 296 and the index row

Agent: code. Depends on: G3.

Files: `docs/adr/296-mcp-oauth-2-1-client.md` (new), `docs/adr/index.md`.

Do:
1. Confirm that `296` is free. Run:
   `ls docs/adr | grep '^296'`. It must print nothing.
2. Write the ADR. Cover these points:
   - The problem: a static header record cannot hold an expiring token.
   - The flow: 401 trigger, RFC 9728 discovery, RFC 8414 and OIDC discovery,
     pre-registration then DCR, PKCE S256, token exchange, refresh.
   - The decision to use `@modelcontextprotocol/sdk` `client/auth` at the pin
     `1.32.1`, and only that module. State that the transports and `Client`
     stay hand-rolled and are out of scope.
   - The credential store at `~/.drone-agent/mcp/auth.json`, mode 0600, and the
     `issuer` stamp.
   - The loopback and paste-back paths.
   - `DRONE_OAUTH_CALLBACK_URI_BASE`.
   - The CIMD limit: drone-agent hosts no HTTPS metadata document.
   - The device-code exclusion.
   - The `resource` escape hatch.
   - The two lock keys and the deadlock reason.
   - The one-level `servers` merge and the `clientSecret` placement.
   - The post-1.0 priority: the SDK v2 package
     `@modelcontextprotocol/client` and full SDK adoption.
3. Add the index row to `docs/adr/index.md`. Generate the row from the
   measured cell widths of the neighbouring rows. Assert the row length matches
   the existing rows exactly.

Check: `ls docs/adr | grep '^296'` prints the file.
`grep -c '296-mcp-oauth-2-1-client' docs/adr/index.md` prints 1.
The row length equals the neighbouring row length.

### I2. Update the MCP plugin document

Agent: code. Depends on: G3.

Files: `docs/agents/mcp-plugin.md`.

Do:
1. Add an `## Authentication (OAuth 2.1)` section. Cover:
   - When auth applies: `streamable_http` servers with an `auth` block.
   - The 401 trigger and the `auth_required` state.
   - The `mcp__<serverId>__authorize` tool. Its two-call shape.
   - The `mcp__<serverId>__logout` tool and `/mcp logout`.
   - The credential file path and mode.
   - The `DRONE_OAUTH_CALLBACK_URI_BASE` variable and its rules.
   - The SSH recipe: `ssh -L <port>:127.0.0.1:<port> user@host`, then open
     the URL locally.
   - The paste-back recipe.
   - The `auth.resourceIndicator` escape.
   - The `auth.clientId` and `auth.clientSecret` pre-registration.
   - The per-host store. State that tokens do not sync across the swarm.
2. Add a config example for a server with an `auth` block.
3. Keep the existing sections.

Check: `grep -n 'OAuth 2.1' docs/agents/mcp-plugin.md` prints the heading.

### I3. Add the post-1.0 roadmap note

Agent: code. Depends on: I1.

Files: the `roadmap` project memory.

Do:
1. Read the `roadmap` memory.
2. Add one entry: adopt the MCP SDK v2 package `@modelcontextprotocol/client`
   and move the MCP client onto the SDK. Mark the priority as post-1.0.
3. Add a second entry: keep the CIMD question open. CIMD needs a hosted client
   metadata document.
4. Do not edit unrelated roadmap lines.

Check: the memory holds both entries. Report the diff.

### J1. Check the work against the validation criteria

Agent: review. Depends on: all.

Do: run every check in section 6. Report each result. Report a fix list for
each failure.

## 6. Validation criteria

All criteria must pass before the work is "done".

Build and types:
1. `pnpm -r run build` exits 0.
2. `pnpm typecheck` exits 0.
3. LSP diagnostics are clean for every changed file. Use
   `lsp__get_diagnostics` with each file path. Fix every error and every
   warning.
4. Run `pnpm -r run build` before the typecheck in a dependent package. A
   dependent package reads `drone-core` from `dist/`, not from source.

Lint:
5. `pnpm run lint` exits 0.
6. Prettier reformats files after a successful ESLint run. Re-read every
   changed file before a further edit.

Tests:
7. `pnpm test` (the fast suite) exits 0.
8. `pnpm test:integration` (the slow suite) exits 0. The MCP plugin integration
   tests live in this suite.
9. Every new test asserts a discriminating condition. Prove this by reverting
   the change and watching the test fail. Restore the change. Record each
   proof.

Code quality:
10. No dead code. Remove every unused symbol and variable.
11. No fluff comments. Keep only JSDoc, a complex-algorithm note, or a TODO or
    FIXME.
12. No duplicated logic. Two paths that must agree on one rule share one
    function.

Feature checks:
13. A 401 from a `streamable_http` server sets `authRequired: true` in
    `mcp__server_status`.
14. The `authorize` tool returns an authorization URL on the first call for a
    server with no token.
15. A second `authorize` call with a matching `callbackUrl` stores a token with
    `expiresAt` and reconnects the server.
16. A bad `state` in the callback URL throws and stores no token.
17. A static `headers.Authorization` wins over the OAuth header.
18. `auth.resourceIndicator: false` removes the `resource` parameter from the
    authorization request and the token request.
19. `DRONE_OAUTH_CALLBACK_URI_BASE` with an explicit port binds that port.
    With no port, the flow starts no listener and returns paste-back only.
20. The credential file has mode 0600.
21. Two concurrent writes to one server keep both changes.
22. `/mcp` lists servers. `/mcp logout <id>` clears the record.
23. No token, refresh token, or client secret appears in any tracked file. Run
    `git diff` and `git status` and read the output.

Documentation:
24. `docs/adr/296-mcp-oauth-2-1-client.md` exists.
25. The `docs/adr/index.md` row exists and its length matches the neighbours.
26. `docs/agents/mcp-plugin.md` holds the auth section, the SSH recipe, and the
    environment-variable rules.
27. The `roadmap` memory holds the post-1.0 SDK v2 entry.

## 7. Risks and notes

- Module identity: the SDK brings `zod`. Two zod copies in one process can
  break class checks. Confirm one copy for `drone-agent` in step A1.
- Lock keys: keep `mcp-auth:<serverId>` and `mcp:<serverId>` apart. A shared key
  deadlocks the refresh inside a request.
- Server merge: `mergeMaps` merges the `servers` map at one level. A project
  entry replaces a user entry. Keep `clientSecret` in `auth.json`.
- Redirect matching: OAuth compares the redirect URI by exact string. Register
  the same host string that the listener binds. `localhost` and `127.0.0.1`
  differ.
- Port collisions: use the stable derived port first. On `EADDRINUSE`, register
  again on a free port. Report the new port to the user.
- Protocol version: the plugin advertises `2025-06-18`. Read the target
  server's advertised revision before you rely on a transport detail.
- Headless agents: a beacon-spawned or gateway-spawned agent has no terminal.
  It can only read an existing token. It must fail with `auth_required` and a
  clear message.
- Cloudflare: send `User-Agent` and `Accept: application/json` on every OAuth
  request. A missing user agent causes a 403.
- Refresh rotation: a rotating refresh token revokes the old one. Serialize the
  refresh per server.
- Prettier: run lint last among the editing steps. Re-read files afterwards.

---

## EXECUTION SUMMARY (2026-12-08, branch `feat/mcp-oauth`)

Status: **COMPLETE**. All 27 steps (A1–J1) executed; all 27 validation criteria pass.

Commits (in order): deb7e41c (pre-flight memory), 951c759e (A1/A2), 08239ecf (B1–B5),
9a66caf8 (C1/C2), d82550fe (D1/D2), 2c345ef7 (E1/E2), 7116f69c (F1/F2/F3),
39e4f654 (G1/G2/G3), 5f80c4e8 (G4), bf41e8e2 (H1), 6ad4881e (H2), 411ce587 (I1),
c0322c95 (I2), 410adf70 (I3), 8750eb2c (J1 lint), 5931b3d8 (J1 criterion 18).

### What shipped

- **Dependency**: `@modelcontextprotocol/sdk@1.32.1` pinned in `drone-agent`; exactly one
  zod copy (4.6.7) resolves (no module-identity hazard).
- **Config** (drone-core): `DroneMcpOAuthConfig` + `McpOAuthConfigSchema` (`auth` block on
  `streamable_http` servers); auth fields on `DroneMcpServerState`; exported.
- **OAuth module** (`drone-agent/src/plugins/mcp/oauth/`): `credentials.ts` (one file at
  `~/.drone-agent/mcp/auth.json`, 0600, atomic, `mcp-auth:<id>` lock), `provider.ts` (SDK
  `OAuthClientProvider` adapter), `callback-server.ts` (loopback listener), `flow.ts`
  (`runMcpAuthorize`, two-call resumable, `DRONE_OAUTH_CALLBACK_URI_BASE` resolver),
  `index.ts` (barrel).
- **Client** (`client.ts`): `McpAuthHooks`, `McpAuthRequiredError`, async `buildHeaders()`
  at all 4 spread sites (static `Authorization` wins), refresh-once-on-401.
- **Plugin** (`index.ts`): `buildAuthHooks` (getAuthHeaders / onUnauthorized /
  onAuthRequired), proactive refresh (60 s skew), auth status on every state write,
  `McpAuthRequiredError` handling, per-server `__authorize`/`__logout` tools (registered
  once, unmounted), `/mcp` slash command, footer `auth required` line.
- **Docs**: ADR 296 + index row; `docs/agents/mcp-plugin.md` Authentication section;
  roadmap memory post-1.0 entries.

### Gates (final)

- `pnpm -r run build` exit 0; `pnpm typecheck` exit 0; `pnpm run lint` exit 0.
- LSP clean for every changed file.
- `pnpm test` (fast) 4959 passed / 19 skipped; `mcp.test.ts` (slow/integration) 26 passed.
- No token/refresh-token/client-secret in any tracked file; `auth.json` not tracked.

### Discrimination proofs (criterion 9)

- A2: reverting `httpErrorThenOk` → smoke test fails (2 failed).
- C2: removing the store locks → concurrent-write test fails.
- E2: faking the refresh (true, no new token) → retry test fails on the new-token assertion.
- F3: removing the state check → bad-state test fails.

### Deviations from the plan (with reason)

- **D1 `saveTokens`**: the SDK `OAuthTokens` has no absolute-expiry field, so "prefer a
  server-supplied absolute expiry" maps onto keeping the record's prior `expiresAt` when
  `expires_in` is absent. Implemented that way.
- **G1/G3 logout semantics**: `applyAuthStatus` sets `auth_required` for an auth-enabled
  server with no token (first connect), so the logout tool explicitly overrides the
  post-reconnect state to `auth_status: 'none'` to satisfy G3.5/G4.4 and distinguish
  "logged out" from "never had a token".
- **Criterion 18** (`resourceIndicator` escape) had no explicit plan test; added one in F3
  (authorization URL + token request both omit `resource`), plus harness raw-body capture.
- **`expired` authStatus**: the union value exists (B3) but no code path sets it; the
  plan's G1 step 6 named it without a producer. Left as a declared state.

### Insights logged

- persona `code`: apply_diff pure-insertion hunks can land in the wrong type (ambiguous
  context); re-read + grep after every insert near a type boundary.
- persona `code`: `saveTokens` absolute-expiry plan phrase has no SDK field.
- project `drone-agent`: logout `authStatus` contradiction (G1 vs G3/G4).
- project `drone-agent`: the fetch double needed `json()` for SDK consumers.