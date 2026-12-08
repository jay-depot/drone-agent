---
tags:
  [
    decision,
    mcp,
    oauth,
    oauth-2-1,
    drone-agent,
    drone-core,
    auth,
    pkce,
    dcr,
    sdk,
  ]
related:
  [
    245-keyword-wiki-index-and-beacon-fusion.md,
    254-swarm-extensions.md,
    255-mcp-swarm-streamable-http-and-auth.md,
  ]
---

# 296 — MCP OAuth 2.1 client (streamable_http)

**Summary**

The `mcp` plugin connected to `streamable_http` MCP servers with one auth
surface: a static `headers` record read once at connect time. Many remote MCP
servers now require OAuth 2.1 and reject an unauthenticated request with HTTP
401. A static record cannot hold an expiring token, so those servers were
unusable. This ADR adds a full OAuth 2.1 client for `streamable_http` servers:
discovery, client registration, PKCE (S256), token exchange, refresh, and
per-request bearer injection. It works on a laptop, over SSH, and on a headless
host.

**Status**: Implemented (branch `feat/mcp-oauth`, 2026-12-08)

## Context

### The problem

`DroneMcpStreamableHttpServerConfig.headers` is captured once when the client
connects (`client.ts`, `createStreamableHttpJsonRpcClient`). It is spread into
every request. A token that expires and must be refreshed cannot live there. No
OAuth code, token cache, or keychain integration existed in the repo.

### The flow (spec-conformant)

1. The server answers a request with HTTP 401 and a `WWW-Authenticate: Bearer
   resource_metadata="..."` header.
2. RFC 9728 protected-resource-metadata discovery finds the authorization
   server.
3. RFC 8414 (and OpenID Connect) discovery finds the authorization-server
   metadata (endpoints, capabilities).
4. Client registration: pre-registration first, then Dynamic Client
   Registration (RFC 7591).
5. Authorization-code flow with PKCE (S256), the RFC 8707 `resource`
   parameter, and a `state` parameter verified on the callback.
6. Token exchange, then refresh on 401 and before expiry.

## Decision

### D1 — Scope

A full OAuth 2.1 client for `streamable_http` MCP servers only. `stdio` servers
read credentials from the environment and get no OAuth (per the MCP
specification).

### D2 — Two triggers, plugin-owned flow

(a) A lazy trigger on HTTP 401. The plugin sets an `auth_required` state. A
request never opens a browser. (b) An explicit tool
`mcp__<serverId>__authorize`. The plugin owns the flow; it is not a workflow.

### D3 — Reconnect after authorize

A successful authorize reconnects the server through the existing
`withKeyLock('mcp:<serverId>', ...)` + `reconcileServerTools` path.

### D4 — One credential file

Credentials live in one file at `~/.drone-agent/mcp/auth.json`, mode 0600,
keyed by server ID. Writes use a temporary file and a rename, serialized by a
key lock. Tokens never live in config. The OS keychain and project scope are
not used.

### D5 — Auth state on the existing surfaces

Auth state rides the existing `mcp__server_status` tool and the footer
fragment. A `logout` action exists. No separate auth-status tool.

### D6 — Async header provider

The static transport header record becomes an async header provider, called at
all four header spread sites in `client.ts` (the GET SSE stream, the
`postJsonResponse` call, the main request, and the DELETE request). The static
`headers` record stays and wins: the OAuth `Authorization` header is added only
when the static record has no `Authorization`.

### D7 — 401 semantics

On HTTP 401, refresh once. Then fail. Set the server state to `auth_required`.
Do not start an interactive authorize inside a request.

### D8 — Client registration order

Pre-registration first, then Dynamic Client Registration.

### D9 — Client secret placement

Never write `clientSecret` into a committed config file. Read it from an
environment variable in config, or keep it in `auth.json`.

### D10 — SSH and headless support

One `authorize` call runs both paths: it starts the loopback listener and
prints the authorize URL. The first path to finish wins. A stable per-server
default port is used. The listener binds `127.0.0.1`. Paste-back is preferred
when `DISPLAY` and `WAYLAND_DISPLAY` are unset. The `ssh -L` recipe is
documented. Tokens do not sync across the swarm.

### D11 — No device-code flow

The device-code flow (RFC 8628) is not implemented.

### D12 — `DRONE_OAUTH_CALLBACK_URI_BASE`

A new environment variable `DRONE_OAUTH_CALLBACK_URI_BASE` holds the redirect
URI base: scheme, host, and optional port. The flow appends `/callback`. The
default is `http://127.0.0.1:<derived port>`. The bind address is derived from
the base: a loopback host binds `127.0.0.1`, any other host binds `0.0.0.0` on
the explicit port. A base with no explicit port starts no listener (paste-back
only). A `http://` non-loopback base logs a warning but does not fail. This is
an environment variable only; there is no config field.

### D13 — Three escapes

(a) Turn off the RFC 8707 `resource` parameter for servers that reject it
(`auth.resourceIndicator: false`, default `true`). (b) Tolerate a bare 401 with
no `WWW-Authenticate` header; probe the well-known paths. (c) Send a
`User-Agent` header and an `Accept: application/json` header on every OAuth
request, to avoid a Cloudflare 403.

### D14 — Expiry and refresh

Store `expiresAt` (epoch milliseconds). Refresh on 401 and before expiry.
Serialize refresh per server, because a rotating refresh token revokes the old
one.

### D15 — Adopt the SDK auth module only

Use the `client/auth` module from `@modelcontextprotocol/sdk`, pinned to
`1.32.1`. Do not use the SDK transports or the SDK `Client`; the hand-rolled
transport stays. A single zod copy resolves for `drone-agent`.

### D16 — Resumable two-call authorize

The `authorize` tool is resumable across two calls. Call 1 (no `callbackUrl`)
discovers, registers, starts the listener, and races a pasted callback URL
against it. Call 2 (with `callbackUrl`) validates `state` and exchanges the
code.

### D17 — Unmounted tool

The `authorize` tool stays unmounted, consistent with the deferred-loading
model. The footer fragment names it.

### D18 — `/mcp` slash command

A small `/mcp` slash command lists servers, shows one server's state, and
runs login/logout.

### D19 — Credential issuer stamp

Every credential record is stamped with the authorization-server `issuer`. A
record is never presented to a different issuer.

### D20 — Auth timeout

The auth flow times out after 5 minutes.

### D21 — Two lock keys

Token-store writes use the lock key `mcp-auth:<serverId>`. Reconcile uses
`mcp:<serverId>`. The keys stay different. A refresh runs inside a request; a
reconcile makes requests. The same key would deadlock them.

### D22 — One-level `servers` merge

`mergeMaps` merges the `servers` map at one level. A project entry replaces a
user entry for the same server ID, and so also drops a user `auth` block. The
`clientSecret` belongs in `auth.json`, not config, to avoid this loss.

## Limits

- **CIMD**: Client ID Metadata Documents need an HTTPS-hosted client metadata
  document. drone-agent hosts no such document, so CIMD is not supported.
- **Device-code flow**: not implemented (D11).
- **DPoP** (RFC 9449): not implemented.
- **OS keychain**: not used. Tokens are plaintext in a 0600 file.
- **Swarm token sync**: not implemented. The store is per-host.

## Post-1.0 priority

Adopt the SDK v2 package `@modelcontextprotocol/client` and move the MCP client
onto the SDK. The CIMD question stays open (it needs a hosted client metadata
document). This is tracked in the `roadmap` project memory.

## Consequences

- A `streamable_http` server with an `auth` block is usable after one
  `authorize` call.
- The static `headers` record keeps working and keeps precedence.
- The credential file is the one new on-disk artifact; it is not committed.
- The SDK `client/auth` module is the only new dependency surface.
