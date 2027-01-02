## LLM provider config via swarm underlays

Coordinator-level config is distributed to agents as a config underlay through
the beacon. The coordinator is the source of truth; the beacon PULLS the
coordinator's global allowlisted entries on its existing 5-minute
`triggerCoordinatorSync` (plus startup), persists the non-secret ones as
`beacon_config scope='swarm'` (secret-bearing rows stay in a memory-only
overlay — see the Stored Secrets section below), and serves the merged view
from its `GET /config` (beacon-local entries win for the same key, one row per
key). The agent's swarm plugin then
applies that merged underlay at session start via the config plugin's
`rebuild()` (which runs registered injectors in precedence order, re-applies
the on-disk user/project layers on top so the most-local config wins
conflicts, and mutates the engine's shared config in place, so the llm
broker and budget service observe the values before the first turn).
Direction is strictly coordinator → beacon → agent. The agent injector
normalizes the beacon's flat dotted-key rows into nested config keys and
rides a single `DroneConfigInjector` at precedence 75 (coordinator-level
config is 50, agent-local config is 100); there is no separate coordinator
injector — the merged view rides the beacon underlay. The injector
drops rows outside the underlay allowlist, rows that fail to parse, and rows
whose `${VAR}` templates reference unset environment variables (one-time
warning per row and failure kind).

The coordinator UI's **Config** page manages the allowed entries (global
allowlist in `drone-core`'s `UNDERLAY_ALLOWLIST`): `providers.*` (whole-entry
units), `llm.active`, `llm.reasoningLevel`, `compaction.enabled`,
`compaction.strategy`, `session.guardrail.*`, and `mcp.servers.*` (whole-entry
units; remote `streamable_http` servers only). API keys and other secrets
are managed through the **Stored Secrets** manager (button at the top of the
Config page) and referenced from settings via the distinct `${secret:NAME}`
token — the coordinator resolves those tokens into the real stored values at
beacon-pull time on the beacon-facing `/api/config/distribution` payload.
Stored values are plaintext-at-rest on the coordinator, masked on read
(`••••` + last 4) and write-only on edit, and never shown in full after
saving. Reference names use the environment-variable charset
`[A-Za-z0-9_]+`, so `${secret:NAME}` can never collide with a receiver-side
`${VAR}` env template (the env regex does not match the colon), and the PUT
route rejects references to secrets that do not exist (400).

Secrets are resolved ONLY on the beacon-facing distribution payload; the
UI-facing `/api/config` listing stays unresolved and masked, so a resolved
value never reaches the UI. Distribution only reaches **approved** beacons
(Plan A server-side status enforcement), with a persistent warning banner in
the UI. Encryption-at-rest is a documented follow-up.

A setting whose `${secret:NAME}` reference cannot be resolved (the secret was
deleted or renamed after save) is dropped from distribution with a warning,
and stays out of every pull until the reference is valid again or the
setting is removed. Legacy `secret:true` rows without a reference are still
honored: their value ships on the distribution payload flagged
`containsSecrets` so the beacon keeps it memory-only.

When a stored secret is added/rotated/deleted or a referenced setting is
saved/deleted, the coordinator fires a payload-less `configChanged` nudge over
the reverse channel; each connected beacon re-pulls immediately. The 5-minute
periodic sync + startup sync remain the correctness floor.

Valid underlay content includes:

- `providers` — full provider entries (protocol, baseUrl, `${VAR}`-templated
  apiKey, parameters, models). Entries merge by key with whole-entry
  replacement: any scope defining `providers.<id>` replaces that entire
  entry, so a swarm-distributed entry cannot be partially overridden by
  local config (define a different id instead).
- `llm.active` / `llm.reasoningLevel` — selection pins.
- `compaction.enabled` / `compaction.strategy` — compaction tuning.
- `session.guardrail.*` — guardrail thresholds.

`${VAR}` interpolation runs receiver-side in both config paths: disk-layer
files are interpolated at parse time, and underlay rows are interpolated by
the agent's beacon injector at session-start apply time — each node resolves
against its own process environment. A swarm-distributed
`"apiKey": "${OPENROUTER_API_KEY}"` therefore authenticates once the
variable exists in the agent's environment. An underlay row referencing an
unset variable is dropped whole (provider entries are whole-entry units; a
half-resolved provider that lists but cannot authenticate is worse than an
honest absence) with a one-time warning per key naming the variable. Set the
env var before launching the agent; env changes take effect at the next
session start, usually the next agent process. A known gap shared with the
disk path: non-identifier variable names like `${FOO-BAR}` are unresolvable
and stay literal. Plaintext keys in underlays are allowed (swarm is a trusted
channel); project-scope files may NOT define `providers` at all — that
combination fails startup validation.

Resolved `${secret:NAME}` values are injected into agents at session start
and are never retained by the beacon: the beacon holds secret-bearing entries
in a memory-only overlay (`containsSecrets`), keeps them out of `beacon_config`
SQLite, and wipes them on process exit. A beacon compromise at rest therefore
yields zero secret material.

### Underlay reactivity (ADR 241)

Changes propagate on the next sync (≤ ~5 minutes) and are applied at the next
agent session start, or mid-session when a plugin-enable catch-up re-runs the
session-start hooks. At apply time the config plugin fires
`onLayersChanged` (new optional method on `DroneConfigCapability`); the llm
broker subscribes and reacts immediately — the model-listing cache is
invalidated and re-warmed, so `/model` never serves a stale pre-underlay
listing, and the active selection is re-evaluated: a swarm-pinned `llm.active`
auto-activates unless a manual selection was already made this session (a
manual choice is kept with a one-time log notice). Ordinary config changes
still wait for the next session start; the underlay is not re-read
mid-session on its own. Spawn-env
asymmetry: coordinator-relayed spawns run with the beacon host's environment
(the shared spawner passes the beacon process's `process.env` plus additive
`config.env`), so a spawned agent resolves `${VAR}` templates against the
beacon host's env, not the coordinator's or gateway's.

# Swarm Plugin

The `swarm` plugin connects to a `drone-beacon` instance to provide swarm-wide personas, skills, and config injection. It is not enabled by default.

## Capabilities

- Registers persona and skill providers at both the beacon and coordinator precedence levels
- Provides a WebSocket-based messaging channel for inter-agent communication
- Registers HTTP storage engines for swarm-scoped insights and principles
- Registers wiki and coordinator tools using the list/mount pattern (3 meta-tools: `list_tools`, `mount_tool`, `unmount_tool`)
- Pushes conversation events to the coordinator
- Registers the `swarm.status` and `swarm.identity` header fragments (see below)

> **Coordinator traffic proxies through the beacon.** The agent never talks to the coordinator directly. All coordinator reads and mutations (session import/list, spawn, list beacons/agents, terminate spawn) hit the **beacon's** `/coordinator/*` proxy routes, which forward to the coordinator via the beacon's trust-gated `CoordinatorClient`. This keeps the beacon as the sole coordinator-facing trust gate (TOFU fingerprint + beacon approval). The now-removed `coordinatorUrl` agent config is gone — the swarm plugin only needs `beaconHost`/`beaconPort`.

### Heartbeat and shutdown

While connected, the agent sends `POST /agents/:id/heartbeat` every 30 s. The
heartbeat now carries the active persona (`{ personaId }`), and the beacon
treats it as an **upsert**: a heartbeat recreates the agent row when the beacon's
stale-agent reaper has deleted it, so a live agent whose row was reaped
reappears within one heartbeat interval.

On a clean exit the swarm plugin's `onShutdown` hook runs first (priority 0)
and sends `DELETE /agents/:id`. An abnormal exit runs no hook; the beacon's
reaper covers that case. See ADR 282.

### Beacon connection lifecycle and retry

The plugin registers its full surface at load time — prompt fragments, the
capability offer, the persona/skill providers, the hooks, the slash commands,
the tools, the heartbeat, and the shutdown hook. It never disables itself
permanently when the beacon is unreachable.

One `POST /agents` gates the connection (`connectToBeacon` in `connect.ts`).
On success it runs `reloadFromBeacon` → `registerSwarmSession` →
`refreshSwarmInfo` → `connectWebSocket`. On failure — a transport error or a
non-2xx response — the plugin retries with exponential backoff
(`1s` doubling to a `15min` cap), forever. The attempt counter resets on the
first success. After the first success the WebSocket owns reconnect.

Swarm content stays empty while the beacon is down: the fragments self-hide,
the tools stay unmounted, and the providers stay empty. The capability is
always offered, so consumers (`extensions`, `search`, `herdr`) get a stable
handle immediately.

The WebSocket `onopen` handler reloads the personas and skills
(`reloadFromBeacon`) in addition to refreshing the swarm info, so providers do
not go stale after a beacon restart.

The retry timer is cleared on `onShutdown` and on session recycle. A retry is
never scheduled while the plugin is shutting down. See ADR 283.

## Shared macros

A macro is a user-authored slash command, defined in a `.macro` file, that the
macros plugin replays as a series of steps (each a slash command or a chat
prompt). Macros are shared across the swarm on the same path as skills —
coordinator DB → beacon mirror → agent provider → slash command. The model
never sees a macro and cannot invoke one; a human types it. See ADR 284.

- **Coordinator store.** Shared macros live in the coordinator's `macros` table
  (`{ id, description, body, scope, createdAt, updatedAt }`; no `personaId` — a
  macro is not persona-ownable). The coordinator UI's **Macros** page lists,
  creates, edits, and deletes them. The raw `.macro` body is the source of
  truth; the description is derived from the body on read.
- **Beacon mirror.** The beacon pulls coordinator macros on its 5-minute
  `triggerCoordinatorSync` (plus startup), stores them with
  `scope: 'coordinator'`, and serves both scopes from `GET /macros`. A macro
  authored on the beacon (`scope: 'local'`) is pushed to the coordinator.
- **Agent-side providers.** The swarm plugin requests the macros broker's
  `DroneMacrosCapability` and registers two providers — `swarm-macro-beacon`
  (`PRECEDENCE_SWARM`) and `swarm-macro-coordinator`
  (`PRECEDENCE_COORDINATOR`). On connect it calls
  `ctx.macrosCap?.reloadMacros()`, so a swarm macro arrives without a restart.
  Refresh is pull-only (connect, reconnect, session recycle).
- **Precedence ladder.** A macro command resolves by the scope ladder; the
  lower number wins: project (2000) > user (3000) > coordinator (4000) > beacon
  (5000). The first provider that supplies the command wins.
- **Reserved-name guard.** A macro must not shadow a built-in slash command.
  `RESERVED_MACRO_COMMANDS` in `drone-core` mirrors the engine's
  `BUILT_IN_SLASH_COMMANDS` (12 commands). The agent-side plugin skips a
  reserved macro and warns; the beacon and coordinator servers reject one with
  HTTP 400.
- **Migration CLI.** A macro is a first-class migration asset type:
  `drone-migrate --type macro --id <id> --to coordinator` promotes a local
  `.macro` file to the swarm (and `--pull` demotes it back). The macro id comes
  from the parsed command in the file body, not the file name. See ADR 286.

The engine's slash-command registry is runtime-mutable
(`unregisterSlashCommand` and `listSlashCommands` on
`DronePluginRegistration`), which is what lets a macro appear after startup or
after connect.

## Coordinator TLS trust and certificate rotation

When the beacon connects to the coordinator over HTTPS, it pins the coordinator's TLS certificate PEM as the `ca` value. A self-signed certificate is its own root, so Node validates the peer against that exact certificate and rejects any other. There is no trust-on-first-use window. See the pin-source flow below.

### The both-sides trust gate

Swarm sync with the coordinator starts only after **both** sides accept:

1. **Coordinator certificate pinned (half A)** — the beacon holds the coordinator's TLS certificate PEM and pins it as the `ca` value.
2. **Coordinator approved the beacon (half B)** — the coordinator's operator has approved the beacon (by ID) in the web UI or via `drone-coordinator --approve-beacon <id>`.

Either side can be satisfied first. Connecting agents surface **both** halves, so the user knows exactly which side is still outstanding.

### Pinning the coordinator certificate

The beacon pins the coordinator's certificate PEM as the `ca` value. The PEM comes from one of:

- **The shared trust file** — `<beacon-config-dir>/coordinator-trust.json`, written by a pre-approval token redemption or by a local certificate read.
- **A local coordinator** — when the coordinator host is an IP literal on a local interface (`127.0.0.1`, `::1`, or the host's own LAN address), the beacon reads `coordinator-cert.pem` from the coordinator's config directory (default `~/.drone-coordinator/`) and saves the trust record. A hostname is not matched (the check is an IP-literal compare, no DNS resolution).
- **A pre-approval token** — a remote beacon run with `--pre-approval-token-path` redeems the token, which carries the coordinator certificate PEM.

Connecting agents surface a `[SECURITY]` warning when either gate half is unmet.

### Approving a pending beacon

A beacon that is not auto-approved registers as `pending` in the coordinator. Approve it by **ID** (there is no approval token) with either:

- **Web UI:** on the beacon detail page or topology view, click **Approve**. Verify the beacon's identity (name/id/host) before approving.
- **CLI:** `drone-coordinator --approve-beacon <id>`.

### Same-host auto-approval (two-signal rule, ADR 332)

The coordinator auto-approves a registration only when **both** signals hold:

1. **The socket peer address is local** — loopback or an address on one of the coordinator host's network interfaces (`isLocalAddress` in `drone-swarm-common`). The peer address comes from the socket, never from the request body.
2. **The registration public key is on disk** — the key is found in a node identity file (`beacon-identity.json` or `node-identity.json`) inside one of the configured `localNodeDirs` (coordinator config key `localNodeDirs`, default `['~/.drone-beacon']`).

This rule replaces the older loopback-only auto-approve, for **beacons and extensions alike**. A caller that satisfies only one signal stays `pending`. An auto-approved row also sets `fingerprintConfirmedAt` (the same-host filesystem is the out-of-band channel). The signed `confirm-fingerprint` announce remains the fallback for manual approval.

> **Limit:** `isLocalAddress` accepts an IP literal only. A hostname (`localhost`) does not match, so a coordinator reached by name is not auto-approved. Use the IP address.

### Rotating the coordinator's TLS certificate

The coordinator's self-signed certificate is stored as `coordinator-cert.pem` and `coordinator-key.pem` in its config directory (default `~/.drone-coordinator/`). It is generated on first startup by `loadOrCreateTlsIdentity` and reused on subsequent startups.

To rotate the certificate (e.g. after a reinstall, or to regenerate a compromised key):

1. **Stop the coordinator.**
2. **Delete the certificate files** so a fresh one is generated on next startup:
   ```sh
   rm ~/.drone-coordinator/coordinator-cert.pem ~/.drone-coordinator/coordinator-key.pem
   ```
3. **Restart the coordinator.** It generates a new self-signed certificate with a **new fingerprint** (logged at startup and available via `drone-coordinator --show-fingerprint` / `GET /health`).
4. **The beacon's pinned PEM now mismatches.** Node rejects the coordinator's new certificate, so swarm sync stops. This is expected — the beacon still holds the old PEM.
5. **Re-pin the new certificate.** Delete `<beacon-config-dir>/coordinator-trust.json`, then re-run the beacon with a fresh pre-approval token, or restart it on a local coordinator host so it re-reads `coordinator-cert.pem`.

> **Note:** The beacon's pinned certificate PEM lives in `coordinator-trust.json` in the beacon's config directory (default `~/.drone-beacon/`). The pre-approval token redemption and the local certificate read both replace it.

## Node identity: the swarm CA (ADR 317)

When the coordinator link is HTTPS, the coordinator holds a separate Ed25519
certificate authority (`coordinator-ca-key.pem` / `coordinator-ca-cert.pem` in
its config directory) and issues short-lived X.509 **client** certificates to
every swarm node.

A node's wire credential is a **session key** (ADR
[333](../adr/333-ram-only-session-keys.md)). The node mints an ephemeral Ed25519
key pair in memory, wraps its public half in a CSR (`CN=<nodeId>`), and asks the
coordinator to sign it. The ephemeral **private** key never touches the disk: it
lives only in a RAM holder for the life of the process, and a restart mints a
new key. The durable identity key stays in the identity file and is used only to
sign issuance requests. The retired `node-client-cert.pem` cache is gone.

- **Issuance** — `POST /api/beacons/trust/issue` (mTLS-exempt, so issuance never
  deadlocks on an expired cert). The body carries `profile: 'session'`. The CSR
  holds an ephemeral key with no trust row, so the coordinator resolves the node
  by `nodeId` and authenticates the request with the **identity-key** signature
  over `${nodeId}:${timestamp}:${csrPem}` (5-minute freshness window), verified
  BEFORE signing and only for rows with `status === 'approved'`. Leaf lifetime is
  `ca.sessionCertTtlHours` (default 1 h). An identity profile (the default) still
  resolves the CSR by its own public key against `beacon_trust` and keeps the
  24 h `ca.clientCertTtlHours` lifetime.
- **Resolution** — the coordinator resolves an inbound client certificate by its
  leaf public key against `beacon_trust.public_key` (identity profile), or — when
  the certificate chains to the swarm CA and its `CN` names a node — by the
  **active** session key for that node. A certificate that does not chain to the
  swarm CA proves nothing and is treated as no certificate presented. At
  registration, a CA-issued cert whose leaf public key matches the claimed
  `publicKey` passes (the server trusts the swarm CA bundle, so `socket.authorized`
  is the chain proof); a CA cert that wraps a different key is rejected with 403.
- **One active key per identity** — the coordinator stores only the active
  session key's public fingerprint (`node_session_keys`). A second issuance for
  an identity displaces the first, and the displaced key stops resolving on the
  **next** request (the "one active key" rule is enforced at presentation time,
  not only at issuance). This turns a stolen-identity attack into a detectable
  event: the attacker and the rightful owner displace each other.
- **Displacement is loud** — when a replacement happens while the previous key
  still has a live reverse-channel connection, or when replacements exceed a
  rate threshold within a minute, the coordinator publishes a
  `node.sessionKeyDisplaced` event (the coordinator UI shows it in its alert
  bar, and the beacon stamps `sessionKeyDisplacedAt` in `GET /info` so a
  connected agent TUI warns). A clean restart (no live connection, one
  replacement) logs at info and stays silent.
- **Recovery** — a node that holds a displaced key is answered 401. The holder
  reissues immediately on the 401 and keeps running (a reissue is not a fatal
  error). Renewal otherwise rides a `min(span/4, 1 h)` timer, and the key is
  swapped into a mutable holder that the pinned fetch and the reverse-channel
  WebSocket read per request, so renewal needs no restart.
- **Startup order** — the beacon issues its session key BEFORE it opens the
  reverse-channel WebSocket and before it registers (ADR 333 D6). On plain HTTP
  the node claims its id (ADR 257) and no key is issued.
- **Rotation** — the FIRST block of `coordinator-ca-cert.pem` is the signing
  CA. To rotate: make the new CA the first block and keep the old cert in the
  bundle — the server trusts the whole bundle, issuance signs with the new CA,
  and old-cert clients keep working until their leaf lapses. Clients pin the
  coordinator's server leaf (see below), never the CA.

> **Scope:** a session key is a **connection credential**, not content
> encryption. Session content stays in cleartext on the coordinator
> (`swarm_events`, `blobs/`) and in the beacon `outbox`. A stolen identity key
> can still authenticate and read stored content. Content access gating is a
> separate, later plan; content encryption is rejected (it would break the FTS
> index, the transcript, and the chat feed).

## Agent-to-beacon TLS trust

The agent pins the beacon's TLS certificate PEM as the `ca` value (ADR 313,
ADR 316). The beacon serves a self-signed certificate, so it is its own root;
Node validates the peer against the pinned PEM and rejects any other. The pin
is read from `swarm.beaconCertPath` (default `~/.drone-beacon/beacon-cert.pem`);
the operator points it at the beacon's `beacon-cert.pem` (for a loopback beacon
that is the local file; for a remote beacon the operator copies it over).

The pin applies only when `swarm.beaconUseHttps` is true. Over plain HTTP there
is no certificate to pin, so the agent uses the native `fetch`.

Both the HTTP path and the WebSocket path are pinned. The WebSocket uses the
`ws` library (the global WHATWG `WebSocket` cannot carry TLS options — its second
argument is a subprotocol). Every beacon HTTP call the swarm plugin makes is
routed through one pinned fetch (`createPinnedFetch`).

The beacon's spawner passes `--beacon-https` and `--beacon-cert-path` to a
spawned agent, so a spawned agent on an HTTPS beacon pins the beacon cert with
no TOFU window.

## Swarm prompt fragments

Beacons and the coordinator can inject **system prompt fragments** into running
drone-agent sessions. A fragment is a stored, addressed DB asset — not a
fire-and-forget push — so it survives agent reconnects and can be listed,
updated idempotently, and deleted.

### Asset model

A fragment row is `{ id, target, content, phase, scope, createdAt, updatedAt, expiresAt }`:

| Field       | Meaning                                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`        | Caller-chosen stable id (`^[a-zA-Z0-9:_-]+$`). Upserting the same `(id, target)` replaces content.                                              |
| `target`    | An `agentId` (a session id; unknown ids are accepted and queued) or the reserved sentinel `broadcast` (all sessions).                           |
| `content`   | Prompt text. Re-sent to the LLM verbatim under the heading below.                                                                               |
| `phase`     | `header` (default) or `footer` — which prompt seam it renders into.                                                                             |
| `scope`     | `local` (beacon-authored) or `coordinator` (mirrored from coordinator). Coordinator-scoped rows **shadow** beacon-scoped rows with the same id. |
| `expiresAt` | Epoch ms expiry, or null. Targeted fragments default to now + 24h; broadcasts never expire by default.                                          |

The primary key is `(id, target)`: the same id can exist as a targeted row and a
broadcast simultaneously. `POST /agents` rejects registering an agentId of
`broadcast` (reserved sentinel).

### Agent-rendered fragments (status, identity, stored fragments)

The swarm plugin registers four prompt fragments:

| Key                      | Phase    | Renders                                                                |
| ------------------------ | -------- | ---------------------------------------------------------------------- |
| `swarm.status`           | `header` | `# Swarm Status` — local beacon, coordinator, registered beacon roster |
| `swarm.identity`         | `header` | `# Swarm Identity` — reserved free-text identity (below)               |
| `swarm.fragments.header` | `header` | `# Swarm Fragments` — stored header-phase fragments                    |
| `swarm.fragments.footer` | `footer` | `# Swarm Directives` — stored footer-phase fragments                   |

Registration order fixes the header order: `# Swarm Status` → `# Swarm Identity`
→ `# Swarm Fragments`. Every render function reads an in-memory store only (no
network I/O in the render path, and prompts are stable whether or not the
beacon is reachable).

The beacon pushes stored-fragment changes as:

- On every WS connect: `fragmentSync` — the full merged current set for the
  connecting agent (targeted-for-agent + all broadcasts, TTL-filtered,
  coordinator-shadowed). Reconnects converge without an ack protocol.
- On upsert/delete of a targeted row: a `fragment` set/remove message to that
  agent (if connected).
- On upsert/delete of a broadcast: `fragmentSync` to all connected agents.
- On the beacon's TTL sweep (60s interval): a remove push for expired targeted
  rows addressed to connected agents.
- Coordinator mirror changes arrive during the beacon→coordinator sync interval
  (default 5 min); on change the beacon fans out `fragmentSync` to all agents.

Render format for stored fragments (ids are model-visible for reference):

```
# Swarm Fragments

## [maintenance-window]

The wiki analytics collector is down until 14:00 UTC.
```

Footer-phase fragments render identically under `# Swarm Directives`.

### Swarm status fragment (`# Swarm Status`)

The `swarm.status` header fragment describes the connected swarm so the model
knows which swarm it runs in. It is always on when the swarm plugin is loaded
(no config key) and hides itself entirely (renders `false`) until it has data.
It reads a cache only — never the network — and the cache is refreshed:

- at plugin load (`onPluginsLoaded`),
- on every WS connect/reconnect, and
- on a 60s interval.

Sources:

| Field              | Source                                                                          |
| ------------------ | ------------------------------------------------------------------------------- |
| Local beacon       | `GET /info` (`{ id, name, coordinatorHost, coordinatorPort, coordinatorLink }`) |
| Coordinator        | `coordinatorHost[:coordinatorPort]` from `/info`                                |
| Coordinator link   | `coordinatorLink` from `/info` (live reverse-channel state)                     |
| Registered beacons | beacon proxy `GET /coordinator/beacons` (name/host/port/status)                 |

#### Coordinator link status

`coordinatorLink` carries `{ configured, connected }`:

- `configured` is true only when the beacon has a coordinator at all.
- `connected` is true only while the beacon's reverse-channel WebSocket to
  the coordinator is open. The beacon records it from
  `coordinator-ws.ts` on every connect, disconnect, and stop.

The value rides `GET /info` and the WS `connected` handshake, so the two
cannot disagree: both read the one `getBeaconInfo()` result. It is liveness,
not trust — the trust gate is separate (see `/coordinator/trust`).

The agent's cache is treated as stale after two refresh intervals (120s). A
stale cache reports "beacon unreachable" rather than hiding the warning,
because a dead beacon means the coordinator's state is unknown, not healthy.
The TUI renders this as a persistent warning in its alert bar.

The beacon also pushes the same `/info` payload in the WS `connected`
handshake, so the cache self-heals after a beacon restart or reconfiguration
without waiting for a fetch. A failed refresh keeps the last known values and
never regresses the roster to empty (only a successful response replaces it).
The refresh loop also runs once immediately at startup, so a beacon that is
down from the first second still produces a "beacon unreachable" warning.

Render shape:

```
# Swarm Status

- Local beacon: home-office (localhost:3457)
- Coordinator: coord.example:3456
- Registered beacons (2):
  - home-office (localhost:3457)
  - workshop (10.0.0.2:3457) · offline
```

The coordinator line is omitted when no coordinator is configured. A roster
entry gets a `· offline` marker when not connected and a `· pending approval` /
`· rejected` marker when its trust status is not `approved`.

### Swarm identity fragment (`# Swarm Identity`)

The `swarm-identity` fragment is a **reserved, user-authored broadcast**: free
text describing the swarm, written from the coordinator web UI's **Identity**
page and rendered as its own top-level `# Swarm Identity` section. It is stored
in the coordinator `fragments` table (`target: 'broadcast'`, `phase: 'header'`)
and rides the normal coordinator → beacon mirror → WS `fragmentSync` path. The
reserved id is excluded from the `# Swarm Fragments` bucket, so it never
double-renders.

Reserved fragments have their own policy (implemented in the shared
`drone-swarm-common` limits module): they may only target `broadcast`, are
excluded from the broadcast/targeted count caps (their own budget), and never
expire (the TTL sweep skips them). The plugin renders `swarm.identity` as its
own fragment and hides it (`false`) until the row exists.

Coordinator authoring uses the general fragment routes
`PUT /api/fragments/:id` and `DELETE /api/fragments/:id`; a write fires the
reverse-channel `fragmentsChanged` nudge, which makes each connected beacon
re-pull immediately (the 5-minute periodic sync remains the floor).

### Limits (provisional constants)

| Limit                              | Value                            |
| ---------------------------------- | -------------------------------- |
| Max broadcast fragments per beacon | 5 (system-reserved ids excluded) |
| Max targeted fragments per agent   | 50                               |
| Max content size                   | 16 KB                            |
| Default targeted TTL               | 24h (implicit `expiresAt`)       |
| TTL sweep interval                 | 60s                              |

Reserved ids (`swarm-identity`) are excluded from the broadcast/targeted caps
and never expire, so the identity can always be saved even at the broadcast cap
and saving it does not consume a user broadcast slot.

### CLI usage

```sh
# Beacon authoring (list also works against the coordinator)
drone-swarm --beacon http://localhost:3457 fragments set maintenance-window \
  --target broadcast --content "Collector down until 14:00 UTC"
drone-swarm --beacon http://localhost:3457 fragments list
drone-swarm --beacon http://localhost:3457 fragments list --target agent-123
drone-swarm --beacon http://localhost:3457 fragments delete maintenance-window --target broadcast

# Coordinator-side list
drone-swarm --coordinator http://localhost:3456 fragments list
```

### Coordinator scope

The coordinator serves `GET /api/fragments` (with `?target=` filter) from its
own `fragments` table. The beacon pulls it on the persona-precedent sync
interval (default 5 min), stores rows with `scope: 'coordinator'`, and fans out
`fragmentSync` to connected agents when the merged set changes. The coordinator
also accepts `PUT /api/fragments/:id` and `DELETE /api/fragments/:id` (the
Identity page is a thin client over the reserved `swarm-identity` id); each
write fires the reverse-channel `fragmentsChanged` nudge so connected beacons
re-pull immediately.

### Security note

Fragments are prompt content injected by whoever can reach the beacon's or
coordinator's write API. This is a deliberate trade-off for the single-user
swarm: the beacon binds localhost/LAN (secure by default; tailscale for remote
access) and requires careful TOFU confirmation on coordinator trust. Do not
expose a beacon's fragment write routes to untrusted networks before release.
