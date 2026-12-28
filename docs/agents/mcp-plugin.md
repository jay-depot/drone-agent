# MCP Plugin (Deferred Tool Loading)

The MCP plugin connects to configured MCP servers and exposes their tools, resources, and prompts to the LLM. Tool loading is **deferred**: an MCP server's tools are registered with the engine **unmounted**, and the runtime-level meta-tools handle discovery and mounting.

## Deferred List/Mount via the Runtime Meta-Tools

Every tool in the engine starts unmounted. Three engine-owned meta-tools are always available:

- **`runtime__list_tools`** — Lists unmounted tools, optionally filtered by plugin (`{"plugin": "mcp"}`) and optionally with input schemas (`includeSchemas: true`). The output is filtered by persona visibility.
- **`runtime__mount_tool`** — Mounts a tool by canonical name (e.g. `"mcp__demo__echo"`). A mounted tool appears in the LLM's tool list with its full schema.
- **`runtime__unmount_tool`** — Unmounts a previously mounted tool.

This bounds context cost to three meta-tools total (not per server), regardless of how many tools the configured servers offer. Real-world MCP servers like Datadog (142 tools, ~70K tokens) or MCP_DOCKER (135 tools, ~126K tokens) can otherwise consume most of the context window with tool definitions alone.

The engine owns this mechanism (`ToolRegistry` in drone-core). The MCP plugin registers its tools directly with `registration.registerTool()` and holds no cache of its own.

## Server Tool Registration

When an MCP server connects, `reconcileServerTools` (in `index.ts`) lists the server's tools and registers each one as an **unmounted** tool named `<serverId>__<tool>`, which the engine prefixes to `mcp__<serverId>__<tool>`. The per-server tool map is kept in `serverToolMaps` for reconnects and fragment rendering.

`reconcileServerTools` is **idempotent and surgical**: it diffs the previously registered set (from `serverToolMaps`) against the freshly listed set and unregisters only tools that vanished, registers only tools that appeared, and leaves persisting tools completely untouched (so their engine mount state is preserved). A no-op reconcile — the common case — changes nothing. This is what makes a repeated connect / list-change / reconnect safe: re-registering an already-registered canonical name would throw `Tool already registered` from the engine.

All reconcile call sites (initial mount, stdio respawn, `tools/list_changed`) are serialized per server through `withKeyLock('mcp:<serverId>', …)` (`shared/keyed-lock.ts`). The lock is a **serializing chain, not a coalescer**: a `notifications/tools/list_changed` arriving mid-reconcile re-lists _afterwards_ (the list did change), rather than being dropped.

## Per-Server Helper Tools

Each connected server also gets two regular unmounted tools for its resources and prompts:

- **`mcp__<serverId>__list`** — Lists resources, resource templates, or prompts (`type: "resources" | "resource_templates" | "prompts"`).
- **`mcp__<serverId>__get`** — Reads a resource by `uri`, or fetches a prompt by `name` (with optional `arguments`).

These helpers are registered **once per server** (tracked in `registeredResourceServers`), so no reconnect or list-change can re-register them and collide.

`mcp__server_status` is registered once at plugin registration time and reports each server's connection state and mounted-tool counts.

Resources and prompts are **not** mounted eagerly — they follow the same deferred pattern as tools.

## Tool List Change Notifications

When the server sends `notifications/tools/list_changed`, `handleToolsListChanged` runs a keyed `reconcileServerTools` for that server only; other servers are untouched. Because the reconcile is surgical, tools that still exist keep their engine mount state.

`registration.unregisterTool(canonicalName)` removes a single tool; `registration.unregisterPluginTools(pluginId)` remains available for bulk removal.

## Reconnect vs. Stream-Open

The client distinguishes two transport events, and the plugin reacts to them differently:

- **`onStreamOpened`** — the GET SSE (server→client notification) stream opened or reopened. The plugin only flips `state.streaming = true` and clears `state.lastStreamError`. It **never** remounts. A streamable-HTTP connect fires this as soon as the GET stream opens — which is the _first_ connect, not a reconnect.
- **`onReconnected`** — a genuine transport reconnect that may have changed the tool surface. It fires **only** on a stdio child respawn, and the plugin reconciles the server's tools there.

An initial connect fires **neither** remount path; the initial mount is the caller's explicit keyed `reconcileServerTools(…, 'ready')` after `createMcpClientConnection` resolves. Both fire-and-forget call sites carry a `.catch`, so a future failure degrades to a log line instead of aborting the process via an unhandled rejection. See ADR 252.

## Server Descriptions

When connecting to a new MCP server, the plugin calls an LLM — via the `llm` optional dependency and the `describer` model role — with the server's tool list. The model writes a one-sentence summary of what the server does. This gives the LLM context for deciding which server's tools to mount.

- **Blocking at connection time** — the description is generated before the server's tools are registered, so a server's first tool listing always has context available. One-time cost per server.
- **Fail-open** — if no LLM is available, or the call fails, no description is produced and the server is still listed (without prose). A failure logs a warning and never throws.

### Caching and Invalidation

Descriptions are cached at `~/.drone-agent/cache/mcp/server-descriptions.json` (user scope, one JSON file keyed by server ID):

```json
{
  "searxng": {
    "description": "A privacy-focused metasearch engine that aggregates results from multiple search sources.",
    "generatedAt": "2026-07-13T19:48:42.000Z",
    "promptVersion": 2
  }
}
```

- **`promptVersion` cache-bust** — each entry records the summarizer-prompt version that produced it. An entry whose `promptVersion` does not match the current version is treated as a cache miss and regenerated on the server's next connect. This is how a prompt change re-summarizes existing servers without a manual cache delete.
- **Writes are serialized and atomic** — the read-modify-write cycle is guarded by a per-path lock and written via a temp file plus rename, so concurrent connects cannot lose an update.
- Tool-list-hash comparison and TTL-based invalidation are **not** implemented (deferred).

## Prompt Fragments

The plugin registers two fragments that tell the LLM which MCP servers exist and how to reach their tools.

### `# MCP Servers` (header)

Lists every configured server with its **available** tool count and, when known, its description. It also carries the reminder blurb telling the model how to browse and mount tools:

```
# MCP Servers

MCP tools must be mounted before use. Call `runtime__list_tools` with
`{"plugin":"mcp"}` to see a server's tools. If a tool you expect from a
server below is missing, list it again — the list may be stale, or the
tool may be named differently.

- searxng (2 tools): A privacy-focused metasearch engine that aggregates results from multiple search sources.
- github (26 tools): Full-featured GitHub automation for issues, pull requests, branches, and code search.
```

The available count is computed **at render time** by passing the server's tool descriptors through the persona capability's `getFilteredTools`, so it reflects exactly what the LLM can mount. With no persona capability, the count falls back to all tools minus any `defaultHidden` ones. Servers with no known description are still listed (id and count, no prose).

The fragment lives in the **header** so its content stays in the cached prompt prefix.

### `# MCP Servers (not connected)` (footer)

Lists **only** servers whose status is not `connected` (i.e. `connecting`, `disconnected`, or `error`), with the status and any `lastError` detail. It renders `false` — contributing nothing — when every server is connected.

Status is volatile, so it rides the **footer** (re-rendered per turn) rather than the header. This keeps connection churn from invalidating the cached prefix while still surfacing the case the reminder above is most useful for: a server whose tools are expected but unavailable.

```
# MCP Servers (not connected)

- github: error — spawn npx ENOENT
```

## Persona Filtering

The persona's `allowedTools` patterns are applied by the engine at the `runtime__list_tools` seam and in the conversation service's tool list, so the LLM only sees tools it is permitted to mount. There is no per-server filtering inside the MCP plugin.

**Known gap:** the per-server `allowedTools` field in `mcp.servers.<id>` is currently **not enforced** — it is read into a set that is never consulted, so an allowlisted-out tool remains visible and mountable. Enforcement was lost when the per-server meta-tools were removed. Tracked as a follow-up.

## Authentication (OAuth 2.1)

A `streamable_http` server with an `auth` block uses an OAuth 2.1 client. This is the full spec flow: RFC 9728 protected-resource-metadata discovery, RFC 8414 / OpenID Connect authorization-server discovery, client registration (pre-registration, then Dynamic Client Registration), PKCE (S256), token exchange, and refresh. `stdio` servers do not use OAuth — the MCP specification says they read credentials from the environment.

See ADR 296 for the locked decisions and limits.

### The 401 trigger and the `auth_required` state

The client never opens a browser inside a request. On HTTP 401 it refreshes the token once. If the refresh fails, it sets the server state to `auth_required` and reports the 401. The `mcp__server_status` tool then shows `authRequired: true` and `authStatus: 'auth_required'`, and the footer fragment renders:

```
- github: auth required — run mcp__github__authorize
```

### `mcp__<serverId>__authorize` (resumable, two calls)

The authorize tool is resumable across two calls.

- **Call 1** (no `callbackUrl`): discovers, registers, starts the loopback listener, and — when the host has an elicitation capability — races a pasted callback URL against the listener. The first path to finish wins. Returns the authorization URL when it needs the caller to paste a callback.
- **Call 2** (with `callbackUrl`): validates the `state`, exchanges the code, stores the token, and reconnects the server.

The tool stays **unmounted** (consistent with deferred tool loading); the footer fragment names it. The flow times out after 5 minutes.

### `mcp__<serverId>__logout` and `/mcp logout`

The logout tool removes the stored credential and reconnects the server. The `/mcp logout <serverId>` slash command does the same.

### The `/mcp` slash command

- `/mcp` — list every server with its status and auth state.
- `/mcp status <serverId>` — print one server's full state.
- `/mcp login <serverId>` — run the authorize flow.
- `/mcp login <serverId> --callback <url>` — finish the flow with a pasted callback URL.
- `/mcp logout <serverId>` — remove the stored credential.

### Credential file

Credentials live in one file at `~/.drone-agent/mcp/auth.json`, mode 0600, keyed by server ID. Writes are atomic (temp file plus rename) and serialized. Tokens never live in config, and the store is per-host: tokens do not sync across the swarm.

### `DRONE_OAUTH_CALLBACK_URI_BASE`

This environment variable holds the redirect URI base: scheme, host, and optional port. The flow appends `/callback`. The default is `http://127.0.0.1:<derived port>`, where the port is a stable hash of the server ID.

- A base with an explicit port binds that port. A loopback host binds `127.0.0.1`; any other host binds `0.0.0.0`.
- A base with **no** explicit port starts no listener; the flow uses paste-back only.
- A `http://` non-loopback base logs a warning but does not fail.

There is no config field for this; it is an environment variable only.

### SSH recipe

On a headless host, forward the callback port to your local machine and open the URL locally:

```
ssh -L <port>:127.0.0.1:<port> user@host
```

Then run `/mcp login <serverId>` on the host and open the printed URL in your local browser. The callback reaches the host through the tunnel. Alternatively, paste the full redirect URL from the browser address bar back into the second `authorize` call (or `/mcp login <serverId> --callback <url>`).

### Pre-registration and escapes

- `auth.clientId` and `auth.clientSecret` pre-register a client. Prefer an environment-variable template for the secret; never commit it. The secret may also live in `auth.json`.
- `auth.scopes` sets the requested scopes (joined into the `scope` parameter).
- `auth.callbackPort` fixes the callback port.
- `auth.resourceIndicator: false` drops the RFC 8707 `resource` parameter, for authorization servers that reject it. The default is `true`.

### Config example

```json
{
  "mcp": {
    "servers": {
      "github": {
        "transport": "streamable_http",
        "url": "https://api.githubcopilot.com/mcp/",
        "auth": {
          "enabled": true,
          "scopes": ["read", "write"],
          "clientId": "Iv1.example"
        }
      }
    }
  }
}
```

## Dependencies

`llm` and `persona` are both **optional** dependencies. Without `llm`, no descriptions are generated (cached ones are still shown). Without `persona`, no tool filtering is applied and the available count is the unfiltered total.

## Distributed MCP Servers (swarm config underlay)

An MCP server entry can be pushed to every connected agent through the swarm config
underlay: set `mcp.servers.<id>` in the coordinator's Config page. The value is a JSON
object (the whole entry). See `docs/agents/swarm-plugin.md` for the distribution path.

Rules:

- **Remote servers only.** A distributable entry must be a `streamable_http` entry with a
  non-empty `url` and no `command`/`args`. A stdio entry is refused by the coordinator
  (HTTP 400) and dropped by the agent. A stdio server belongs in local config.
- **Whole entry only.** The key must be exactly `mcp.servers.<id>`. A deeper key
  (`mcp.servers.<id>.headers`) is refused.
- **Use a template for a credential, never a literal.** Write `${secret:NAME}` (resolved
  by the coordinator, held memory-only on the beacon) or `${VAR}` (resolved from the
  agent's environment). A literal token in a `secret: true` row is masked on read, but a
  literal token in a non-secret row is stored and served as-is.
- **Applied at session start.** The underlay is applied at session start. A change takes
  effect at the next session start.
- **Add-only.** A distributed entry connects a server the agent did not have. It does not
  remove or reconnect a server mid-session. To remove a distributed server, delete the
  coordinator entry; to override it locally, set `mcp.servers.<id>: null` in local config
  (the local layer wins).
