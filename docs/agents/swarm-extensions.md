# Swarm Extensions

A **swarm extension** is a beacon that declares a capability manifest. There is
one registry, one protocol, and one trust path: an extension connects to the
same `/ws/beacon` endpoint and registers through the same `POST /api/beacons`
as any beacon. "Extension" is a **role**, not a type — a node is an extension
iff it declares a manifest.

Extensions let an external service:

- inject prompt fragments, one-shot system reminders, and **proxied tools** into
  agent sessions, and be **notified on agent session start**;
- do anything a beacon already can;
- register **proxied API actions** the coordinator serves as REST routes;
- ship a **front-end bundle** the coordinator UI loads.

See ADR [`254-swarm-extensions`](../adr/254-swarm-extensions.md) for the full
design (D1–D20).

## Protocol

### Registration

An extension registers exactly like a beacon (`POST /api/beacons`), advertising
`extension: { protocolVersion: 1 }` in the registration payload. On the primary
port the request is mTLS-authenticated with an Ed25519 identity + TLS cert, and
the coordinator resolves the node by the presented client certificate's leaf
public key (ADR [317](../adr/317-swarm-ca-node-identity.md)). On the unencrypted
web port there is no client certificate, so the node id is claimed and the
coordinator trusts it because the port is bound to loopback
(ADR [257](../adr/257-extension-node-web-port-transport.md)).

### Transport

| Port            | Default                | Identity                | Has `/ws/beacon`? |
| --------------- | ---------------------- | ----------------------- | ----------------- |
| Primary (swarm) | 3456                   | mTLS client certificate | Yes               |
| Web             | 8080 (bound 127.0.0.1) | claimed node id         | Yes               |

An extension connects to the coordinator's **primary (swarm) port** — the same
port a beacon uses, `https://` and 3456 by default. The node presents an mTLS
client certificate and holds a pinned copy of the coordinator certificate as
its `ca` value, so there is no trust-on-first-use window.

Two things make that work end to end. The SDK **does** implement the enrollment
loop: when `coordinatorUrl` is `https:`, `createExtensionNode` runs
`createClientCertEnrollment`, retries every 60 s until it holds a CA-issued
certificate, then renews it (ADR [317](../adr/317-swarm-ca-node-identity.md)).
And **pre-approval tokens** close the approval gap for a node the coordinator
has never seen: the node redeems a token once and the coordinator marks it
approved (ADR [258](../adr/258-pre-approval-tokens.md)). See
[Pre-approval tokens](#pre-approval-tokens) below.

Same-host auto-approval uses the two-signal rule (local socket address AND the
public key on disk) for extensions exactly as for beacons
(ADR [332](../adr/332-ca-only-identity-and-symmetric-filesystem-trust.md)).
The **web port** is the older transport, kept for a node on the coordinator
host. It is unencrypted, bound to loopback, and the reverse-channel socket
claims its node id (via `?beaconId=` and the `x-node-id` header). A same-host
node on this port is auto-approved by the two-signal rule (local socket address
AND the identity key found on disk). It does not work for a remote node.
Pointing an extension at it, or at the primary port with no way to obtain a
pinned certificate, leaves the node unable to reach the coordinator or stuck
pending forever.

### Manifest (over the reverse channel)

After connecting to `/ws/beacon`, the node sends a **manifest** frame:

```jsonc
{
  "type": "manifest",
  "protocolVersion": 1,
  "capabilities": [
    {
      "name": "swarm.session.list",
      "description": "List swarm agent sessions.",
      "paramSchema": { "type": "object", "properties": {} },
      "responseSchema": { "type": "object" },
      "timeoutMs": 15000,
      "exposed": "mcp",
    },
  ],
  "bundles": [{ "name": "status-panel", "version": "0.1.0", "hash": "…" }],
}
```

`protocolVersion` rides **both** the registration payload and the manifest
frame; a mismatch is logged and rejected in v0 (no negotiation). Manifests use
**replace semantics** — re-sending replaces the catalog.

### Capability tiers

Each capability carries an `exposed` tier, `'mcp' | 'ui'` (default `'mcp'`):

- **`mcp`** — visible to MCP clients (when the extension serves MCP) and
  callable as an agent tool.
- **`ui`** — a coordinator-UI-only capability. Hidden from MCP `tools/list` and
  rejected on the agent tool route with **403 `CAPABILITY_NOT_AGENT_CALLABLE`**.

The tier is advisory metadata; the enforcement lives in each extension's MCP
surface and in the coordinator's `invoke` (agent caller).

### Node → coordinator frames

| Frame           | Purpose                                                    |
| --------------- | ---------------------------------------------------------- |
| `manifest`      | Declare/replace the capability catalog + bundle list.      |
| `inject`        | Push an injection (`kind: fragment \| reminder \| tools`). |
| `inject-remove` | Remove a prior injection (by id, or drop all of a kind).   |
| `response`      | Reply to a command (`{ id, ok, status, body }`).           |

### Coordinator → node frames

| Frame     | Purpose                                                       |
| --------- | ------------------------------------------------------------- |
| `command` | `invokeAction` / `invokeTool` (UUID request/response).        |
| `event`   | `sessionStarted` / `sessionEnded` (non-blocking push to all). |

### Session lifecycle

On agent session registration the beacon forwards a **names-only snapshot**
(`sessionId, personaId, beaconId, interactive, isSubagent, cwd,
enabledPlugins[], mountedTools[], extensionHint?`) in the
`POST /api/sync/sessions/register` body; the coordinator persists it and pushes
`sessionStarted` to **every** node. On node connect the coordinator **replays**
`sessionStarted` for currently-active sessions so a restarted extension
recovers. `sessionEnded` fires on the existing end path.

First-turn race caveat: the push is non-blocking, so an extension that needs
turn-1 presence pushes at connect time.

## Injections

- **`fragment`** — persistent prompt content; `phase: 'header' | 'footer'`
  (default header, ordered after built-ins); optional `ttlMs`. Lives until
  removed, TTL expiry, session end, or extension disconnect.
- **`reminder`** — a one-shot system reminder (`_runtime.queueSystemReminder`).
- **`tools`** — a **selection** of catalog capabilities to expose as tools.

Agent state is an `ExtensionInjectionStore` keyed `(extensionId, injectionId)`
with its own `# Extension Injections` header fragment + footer bucket and a
per-extension per-session budget (~50 KB / 20 injections).

Transport: the coordinator resolves the host beacon from
`swarm_sessions.beacon_id` and sends `sendBeaconCommand(beaconId, 'inject', …)`;
the beacon relays `{ type: 'injection', payload }` to the target agent over its
WebSocket. The agent `extensions` plugin receives it through the swarm plugin's
generic `DroneSwarmCapability.registerWsHandler` seam.

## Proxied tools

A `tools` injection selects catalog capabilities; the coordinator resolves the
schema from the manifest (single source of truth) and the agent registers each
as `extensions__<extId>__<sanitized>`, **unmounted** in the `ToolRegistry` (the
MCP pattern — the list/mount meta-tools and persona filters apply unchanged).

The registered name is **sanitized**: every character outside `[a-zA-Z0-9_-]`
becomes `_`, so a capability `card.move` yields the tool
`extensions__<extId>__card_move`. A dot inside an LLM-facing tool name breaks
the Kimi K2 parser (ADR [028](../adr/028-tool-name-separator.md)), so the raw
capability name — which keeps its dots — must never become a tool name (ADR
[276](../adr/276-extension-tool-name-sanitization.md)). Colliding sanitized
names get a `_1`, `_2`, … suffix. The **proxy call still uses the raw
capability**, because the manifest is keyed by it.

Tool call path (the agent never talks to the coordinator directly):

```
LLM calls extensions__<extId>__<sanitized>
  → agent POSTs /coordinator/extensions/<extId>/tools/<capability> on its beacon
  → beacon forwards to the coordinator (mTLS)
  → coordinator sendBeaconCommand(extId, 'invokeTool', { action, params, sessionId })
  → extension
  → { ok, status, body } returned verbatim → tool result
```

## Proxied API actions

`POST /api/extensions/:nodeId/actions/:action` (web-token / localhost auth)
enforces the action's `paramSchema` (400 on failure) and returns the node's
`{ ok, status, body }` verbatim. The official audience is front-end / external
consumers; agents use tool injection instead.

## Front-end bundles

Upload (mTLS-authenticated) via JSON + base64 file list:

```
PUT /api/extensions/bundles/:name
{ "version": "1.0.0", "files": [{ "name": "index.js", "contentBase64": "…", "contentType": "application/javascript" }] }
DELETE /api/extensions/bundles/:name
```

Served same-origin from the coordinator web port at
`/plugin-scripts/:nodeId/:hash/:name` (and `/plugin-styles/…`). The UI manifest
`GET /api/extensions` lists `{ nodeId, connected, capabilities, bundles: [{ name,
version, hash, scriptUrls, styleUrls }] }`.

The client contract mirrors the alice model: a bundle's `module.default` is
`{ regions?, routes?, onReady?(api) }`, with React shared via
`globalThis.React`. Bundles are loaded by dynamic `import()` — same-origin,
full page trust, no sandbox in v0.

The `onReady(api)` hook receives a `UIExtensionApi` with `registerComponent`,
`registerRoute`, `fetch` (authenticated same-origin), and `navigate(path)`
(client-side navigation without a page reload). Bundles cannot import
`react-router-dom` — only react/react-dom are external — so `api.navigate` is
how a bundle moves the app to another route.

It also receives `api.ui: DroneUI`, the host-provided UI helpers. `DroneUI` is a
bag of sub-objects keyed by area; its first sub-object is `errors`, with three
methods that report through the **host error toast** (so a bundle needs no error
surface of its own): `show(message)`, `fromResponse(res)` (reads a non-ok
`Response`, shows the message, returns it), and `fromThrown(err)` (turns a
thrown error into a message, shows it, returns it). `fromResponse` and
`fromThrown` return the normalized message so a caller can show the **same**
message inline and in the toast; a fire-and-forget caller ignores the return
value (ADR [274](../adr/274-card-modal-and-drone-ui-error-api.md)). The host
toast viewport sits at `z-[1100]`, above the extension modal backdrop
(`z-index: 1000`), so a toast raised from inside a bundle modal is visible.

**The host owns extension navigation.** For every registered route the host
renders one sidebar `NavLink` from `route.title`, styled with the same classes
and `isActive` logic as the core nav items. A bundle **must not** draw its own
sidebar entry — that would show two links and re-introduce a full page reload.

**UI regions (v0):** `sidebar-nav`, `topology-widget`, `topology-card`,
`topology-page`, `sessions-widget`, `session-card`, `session-page`,
`settings-panel`. Arbitrary plugin routes (`{ path, title, component }`) are
allowed. The Topology page splits into **Beacons** and **Extensions**; the
**Settings** page hosts Coordinator Settings, Shared Agent Config (the moved
Config page), and one core-headed section per extension.

Extension routes load asynchronously. Until they settle, an unmatched path
shows a `Skeleton` placeholder instead of redirecting, so a deep link to an
extension route (`/board`) renders the route once its bundle arrives (ADR
[272](../adr/272-extension-routes-first-class-nav.md)).

The registry is **mount-stable**: the loader runs once, and navigation does not
re-run it. `useExtensions` keeps `navigate` and `authFetch` in refs, so `load`
has a stable identity and the provider effect runs only at mount (ADR
[273](../adr/273-extension-registry-navigation-teardown.md)). A render crash in
a page is caught by a reusable `ErrorBoundary` (keyed by pathname) that shows a
"Try again" panel and logs to `console.error`, instead of a silent blank area.

## Building an extension

Use the SDK in `drone-swarm-common`:

```ts
import { createExtensionNode } from 'drone-swarm-common';

const node = await createExtensionNode({
  coordinatorUrl: 'https://127.0.0.1:3456',
  dataDir: '/var/lib/my-ext',
  id: 'my-ext',
  name: 'My Extension',
  capabilities: [
    { name: 'my.thing', description: '…', paramSchema: { type: 'object' } },
  ],
  handlers: {
    onInvokeAction: async (cap, params) => ({
      ok: true,
      status: 200,
      body: {},
    }),
    onSessionStarted: snapshot => {
      node.injectFragment({
        target: snapshot.sessionId,
        id: 'ctx',
        content: '# Hello',
      });
    },
  },
});

await node.uploadBundle({ name: 'panel', version: '1.0.0', files: [/* … */] });
```

`node` exposes `injectFragment / injectReminder / injectTools /
removeInjection / declareManifest / uploadBundle / getFetch / stop`.

The reference implementation is the **`mcp-swarm`** workspace package: it
declares a small swarm catalog and exposes it to external MCP clients over
**streamable HTTP**, mapping each MCP tool 1:1 onto a catalog capability. It
runs as a long-lived daemon, guards its endpoint with **named auth tokens**, and
serves a **settings-panel** bundle for token management. See
[`mcp-swarm/README.md`](../../mcp-swarm/README.md) and ADR
[`255-mcp-swarm-http-transport-and-tokens`](../adr/255-mcp-swarm-http-transport-and-tokens.md).

The second reference extension is **`drone-swarm-project`**: a kanban board that
owns its data and, on a matching card move, enqueues a paced agent spawn. It is
also the **first real TSX bundle** in this repository — the board UI is authored
as TypeScript JSX and compiled with esbuild (unlike `mcp-swarm`, which embeds a
JS string). See [`drone-swarm-project.md`](drone-swarm-project.md) and ADR
[`271-drone-swarm-project-kanban-extension`](../adr/271-drone-swarm-project-kanban-extension.md).

## Gateway as an extension

`drone-gateway` uses this protocol to reach its coordinator. When
`coordinatorUrl` is set the gateway registers as an extension node and routes
**all** coordinator traffic through the node's mTLS `getFetch()`. The old
web-port-plus-Bearer-token path and its `coordinatorToken` config key are gone.

v0 is a **sender**: the node carries spawn and management requests, so the
gateway no longer needs a shared secret. It does **not** declare callable
capabilities or ship a front-end bundle — its manifest is
`{ protocolVersion: 1, capabilities: [], bundles: [] }`. The node is still an
extension because it declares a manifest.

```jsonc
// config.json
{
  "coordinatorUrl": "http://127.0.0.1:3456",
  "swarmExtension": {
    "id": "drone-gateway", // default
    "name": "Drone Gateway", // default
    "dataDir": "<configDir>/extension", // default; "~" expanded
    "requestTimeoutMs": 15000, // default; bounded coordinator fetch
  },
}
```

Behaviour:

- **Implicit gate.** `coordinatorUrl` presence enables the extension. Without
  it the gateway is a standalone chat agent runner. `coordinatorToken` is a
  removed key and a hard error when present.
- **Boot now.** The gateway serves conversations at once. Registration retries
  in the background (1 s to 30 s, without end), as does the WebSocket.
- **Not ready yet.** Until the node exists, coordinator requests reject with
  `coordinator unavailable: gateway extension node not connected`.
- **Bounded fetch.** A stalled coordinator rejects after
  `requestTimeoutMs` with `coordinator did not respond within <ms> ms`.
- **Extension hint.** Every spawned agent is stamped
  `drone-gateway:<conversationId>` — coordinator mode as
  `config.extensionHint`, local mode as `--extension-hint`. Stamp-only in v0.
- **Session events.** `sessionStarted` / `sessionEnded` are wired to debug logs;
  filtering by hint is the next phase.
- **Shutdown order.** Injection API → Gateway Engine (agents terminate over the
  live node) → node → exit.

See ADR
[`256-gateway-swarm-extension`](../adr/256-gateway-swarm-extension.md).

## Pre-approval tokens

A **pre-approval token** pre-approves a remote node. The user mints the token in
the coordinator UI, gives the token file to the node, and runs the node once
with `--pre-approval-token-path`. The node registers, redeems the token, and
exits. The coordinator marks the node approved. A later start of the same node
connects without manual work. See ADR
[`258-pre-approval-tokens`](../adr/258-pre-approval-tokens.md).

The token is a **sensitive credential**. The UI shows a warning and shows the
token one time only.

### The token file

```json
{
  "durableId": "3f2a…-uuid",
  "pubKey": "<coordinator Ed25519 public key, base64 SPKI>",
  "tlsCertPem": "-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----\n",
  "burnKey": "-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----\n",
  "sig": "<base64 Ed25519 signature>"
}
```

### The flag

`mcp-swarm` and `drone-gateway` accept `--pre-approval-token-path` in both the
`=value` and the ` value` forms.

```
mcp-swarm --pre-approval-token-path=./token.json
drone-gateway --pre-approval-token-path ./token.json
```

With the flag the node performs a one-shot run: it registers, redeems the token,
writes the trust file, and exits 0. Without the flag it serves as usual.

### The trust file and pinning

The one-shot run writes `{coordinatorUrl, tlsCertPem}` to
`<dataDir>/coordinator-trust.json` (mode `0600`). `createExtensionNode` reads
that file when it receives no explicit certificate PEM. The node **pins** the
coordinator's TLS certificate PEM as the `ca` value, so there is no
trust-on-first-use window. A mismatch is refused.

### The node client certificate (ADR 317)

The one-shot redemption run also offers a CSR over the node's Ed25519 identity
key. When the coordinator issues a client certificate in the redemption
response, the run writes it to `<dataDir>/node-client-cert.pem` (mode `0600`).
`createExtensionNode` loads that cache into a mutable identity holder that
both presentation paths read: the pinned HTTP fetch and the reverse-channel
WebSocket options. A missing or expired cache seeds the holder with the legacy
RSA TLS identity (transition path).

**Renewal loop:** when the coordinator URL is `https:`, the node runs the same
enrollment loop as the beacon (`createClientCertEnrollment` in
`drone-swarm-common`). It retries every 60 s until the node holds a
certificate, then renews every `min(span/4, 1 h)`. A renewed cert is swapped
into the holder and presents on the node's next connection — no restart and
no forced reconnect (TLS validates the client cert at handshake only). A
failed reissue keeps presenting a still-valid cached cert; only an
expired-or-absent cert falls back to the RSA identity. Issuance failures warn
once per contiguous failure streak, then drop to debug until a success resets
the guard. `stop()` clears the renewal timer. Over plain HTTP there is no
client-cert presentation, so the loop does not start.

## Constraints (v0)

- **Transport**: a remote extension connects to the coordinator's primary
  (swarm) port, the same one a beacon uses, with mTLS and a pre-approval token
  (ADR [258](../adr/258-pre-approval-tokens.md)). The unencrypted loopback web
  port remains as the older transport for a node on the coordinator host; see
  [ADR 257](../adr/257-extension-node-web-port-transport.md) for the accepted
  risks of trusting a claimed node id on that port.
- No sandbox for front-end bundles (same-origin, full page trust).
- A disconnected node → 503; a timeout (15 s default, per-capability override)
  → 504 / tool-error; no retry.
- The beacon refactor onto the SDK is deferred. The gateway is replatformed
  (ADR [256](../adr/256-gateway-swarm-extension.md)); the callee direction, tool
  and prompt injection, the gateway config UI, and remote extensions are
  deferred.

## Gateway as an extension

With `coordinatorUrl` set, the gateway registers as an extension node (ADR
[256](../adr/256-gateway-swarm-extension.md)). As of ADR
[270](../adr/270-gateway-agent-self-scheduling.md) it is no longer **sender
only**: it declares three callable capabilities — `schedule_wakeup`,
`schedule_list`, `schedule_cancel` — so a `persona-assignment` agent can
schedule a one-time wake-up for itself. Each capability is `exposed: 'mcp'`, so
it materializes as the agent tools `extensions__drone-gateway__schedule_*`
(left **unmounted**; the model mounts them with `runtime__mount_tool`). A
`tools` injection plus one `# Scheduled Wake-ups` guidance fragment are pushed
on `sessionStarted` for a schedule-enabled conversation. This requires the
spawned agent to run the `swarm` and `extensions` plugins and the gateway to
reach a beacon. v1 supports **local spawn mode only** — the coordinator path
returns no reply.
