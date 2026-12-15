# drone-gateway

Standalone service that connects chat platforms to the drone swarm. Receives messages from chat platforms (Matrix, Telegram, Slack), routes them through control surfaces, and sends responses back. Acts as the bridge between human conversation and agent coordination.

## Language

**Gateway**:
The standalone service itself. Loads config, initializes service adapters, runs the message routing loop, and communicates with the coordinator.
_Avoid_: Bridge, relay, proxy, chat bot

**Service Adapter**:
A platform integration (Matrix, Telegram, Slack). Each adapter knows how to connect to that platform's API, authenticate, and translate between platform-specific message formats and the gateway's internal format. The adapter **owns conversation routing** — it determines the `conversationId` for each incoming message (room ID, DM peer ID, etc.).
_Avoid_: Connector, driver, integration, channel

**Control Surface**:
A configuration that maps a chat conversation (room, DM, channel) to a behavior. Each conversation gets a **dedicated instance** of its control surface(s), created at engine start time. A control surface is never invoked for a conversation other than its own. Multiple control surfaces can be attached to the same conversation as an ordered array (first-match-wins).
_Avoid_: Handler, rule, mapping, route

A control surface may expose an optional `dispose(): Promise<void>` (see **Surface Disposal**). The engine calls it once at shutdown for every instantiated surface.

**Conversation**:
A single chat conversation identified by a `conversationId`. For Matrix, rooms use the room ID (e.g. `!abc:matrix.org`) and DMs use `dm:@peer:server`. The conversationId is opaque to the engine and control surfaces — only the adapter knows the scheme.
_Avoid_: Channel, thread, room

**Wildcard Control Surface**:
A control surface attached to the reserved conversationId `"*"`. It acts as a catch-all for any conversation that doesn't have an exact match. Configured via the `_default_.json` file in the adapter's conversations directory. Evaluated after exact matches (first-match-wins still applies within the wildcard's surface array).
_Avoid_: Default handler, fallback, catch-all

**Discard Control Surface**:
A built-in control surface type (`type: "discard"`) that silently consumes messages, returning `{ response: null, handled: true }`. Used for explicit "/dev/null" routing (e.g., wildcard catch-all for unknown DMs). Makes the intent observable in logs.
_Avoid_: Null surface, dev-null, black hole

**Persona Assignment**:
The gateway spawns an agent with that persona on the conversation's resolved **Spawn Target Beacon** and with the conversation's resolved **Working Directory**, sends the message as a task, and returns the response. The agent is kept alive between turns, terminated after the **Inactivity Timeout** (and re-spawned lazily on the next message), re-spawned once if `sendMessage` fails because the agent died, and disposed at gateway shutdown.

Its delivery-and-reply behaviour is governed by a per-surface **Surface Mode** (`config.mode`). In `active` (the default) each inbound turn is tagged with the speaker's name (see **Chat Tag**) and answered; in a multi-user room the turn also carries a per-turn **Room Instruction** telling the model it may decline to respond, and a reply equal to the **No-Response Sentinel** (or a `null` reply) posts nothing. In `passive`/`observer` the surface buffers messages and answers them as one **Catch-Up** round (on the **Catch-Up Cadence** timer, or immediately on a mention for `passive`), with a per-mode instruction and a hard, code-enforced reply block. The **Outbound Ledger** drain runs in every mode. Because it defines `handleBatch`, it is **batch-eligible**: a burst of messages in a single-surface conversation is coalesced and answered once (see **Message Batcher**).
_Avoid_: Persona router, persona mapper, persona binding

**Swarm Console**:
A control surface that exposes coordinator commands as chat-accessible dot-notation commands of the form `swarm.<namespace>.<command> [args] [--flags]`. It parses the line itself and calls coordinator REST endpoints directly (no LLM, no agent), and requires a configured `coordinatorUrl`. v1 commands: `swarm.help`, `swarm.broadcast`, `swarm.persona.{list,create,update,delete}`, `swarm.skill.{list,create,update,delete}`, `swarm.session.{list,get}`, `swarm.beacon.{list,status,spawn}`, `swarm.agent.{status,terminate,inject,persona}`. A command that needs a coordinator endpoint that does not yet exist (`swarm.agent.focus`, `swarm.agent.interrupt`, `swarm.beacon.policy`, `swarm.session.search`, `swarm.session.delete`) is not in the grammar.
_Avoid_: Admin console, swarm shell, command surface

**Surface Registry**:
The engine's lookup table from a control surface `type` to the factory that builds per-conversation surface instances. Factories receive `(spec, conversationId, ctx)` where `ctx` is a `SurfaceContext` (`spawnBackend` + optional `swarm` API + engine-resolved `targetBeaconId`, `workingDir`, `idleTimeoutMs`, `debounceMs`). Replaced the earlier hardcoded `switch` in the engine. The engine also holds a **Spawn Backend Registry** — the same register/get/types shape, keyed by `SpawnBackendType`, from which each surface's backend is resolved.
_Avoid_: Surface table, factory map

**Spawn Target Beacon**:
The beacon a conversation's agents spawn on, taken per surface as `controlSurfaces[].config.targetBeaconId` and injected into that conversation's `SurfaceContext`. **Its presence selects the spawn mode**: present ⇒ coordinator mode (spawn on that beacon); absent ⇒ local mode (no beacon). There is **no** gateway-wide beacon default, so a coordinator surface always names its beacon inline. Only a **spawning** surface may carry it — a `targetBeaconId` on any other surface is warned about and dropped, and an invalid one (not a non-empty string) on a spawning surface is a load error. `CoordinatorSpawnBackend` holds no ambient beacon: it records the beacon on the session it returns, and termination targets that recorded beacon.
_Avoid_: Spawn host, target host, agent location

**Working Directory**:
The directory a conversation's spawned agent runs in, set per surface as `controlSurfaces[].config.workingDir`. There is **no** gateway-wide default. The engine resolves it (validating that it is a non-empty absolute string after `~`/`~/` expansion, ≤ 4096 chars) and injects it as `ctx.workingDir`; the surface passes it to `spawnSession`. Absent means the mode default: local mode inherits the gateway process cwd, coordinator mode omits the field so the beacon applies its `defaultSpawnRoot`. Local mode has no whitelist; coordinator mode is whitelisted by the beacon's `spawnRoots`. The directory gives each bot a pseudo-project for memories and scratch files, and is how continuity survives an idle/death re-spawn.
_Avoid_: cwd, project path, working folder

**Inactivity Timeout**:
How long a spawning surface keeps its agent alive with no sign of life at all. Resolved as `controlSurfaces[].config.lifecycle.idleTimeoutMs ?? config.idleTimeoutMs` (gateway-wide) ?? a built-in default (300000 ms). `0` disables the timer. The timer is (re)armed at turn start and **resets on any activity** — an NDJSON line from the agent, or a new message — so it fires only after that long with no activity at all, and never kills a turn that is still making progress (ADR [323](../docs/adr/323-gateway-inactivity-timeout-and-safe-restart.md)). A separate per-turn **hard cap** (a module constant, 3600000 ms, never reset) is the absolute ceiling on one turn, cleared when the turn settles. Both timers are `unref()`'d so they cannot hold the process open. On expiry the surface terminates the agent and drops the session; the next message lazily re-spawns. The surface posts a short "the agent restarted; retrying…" notice when a failed turn is retried, where a reply of that round would post.
_Avoid_: keepalive, TTL, expiry

**Hard Cap**:
The absolute ceiling on a single agent turn (a module constant `TURN_HARD_CAP_MS`, 3600000 ms). It is armed at turn start, never resets on activity, and is cleared when the turn settles. It bounds a turn that chatters forever without ever going silent, which the **Inactivity Timeout** alone would not catch. On expiry the surface terminates the agent like any other timeout (ADR [323](../docs/adr/323-gateway-inactivity-timeout-and-safe-restart.md)).
_Avoid_: turn ceiling, max turn, deadline

**Surface Mode**:
A spawning surface's delivery-and-reply axis (`controlSurfaces[].config.mode`): `active` (default; one turn per message, replies posted), `passive` (buffer messages, no per-message turn; a **Catch-Up** runs on the **Catch-Up Cadence** or immediately on an `@`-mention, and only a mention round posts), or `observer` (buffer; catch-up on the cadence only; **never** posts). Mode is a _delivery_ axis, not merely a reply filter — a discarding mode does not run a turn per message. It defaults to `active` and is applied surface-side; an invalid value is a hard load error. The `SurfaceMode` primitive lives in a leaf module (`surfaces/mode.ts`) so it can later govern swarm-managed agents too.
_Avoid_: reply mode, bot mode

**Catch-Up (Flush)**:
The act of flushing a `passive`/`observer` surface's buffered inbound window as **one** turn. The buffer is **in-memory** on the surface: it survives an **Inactivity Timeout** terminate, but not a gateway restart (accepted). A flush drains the buffer **atomically** (snapshot-and-clear), so messages that arrive while a flush is in flight land in the next window. An empty flush is a no-op — no spawn, no turn.
_Avoid_: backlog replay, digest, drain

**Catch-Up Cadence**:
Inert in `active`. With defaults the cadence (15 min) exceeds the **Inactivity Timeout** (5 min), so every observer tick is a cold-spawn + **Snapshot Store** restore — correct because the snapshot/restore continuity exists.
_Avoid_: poll interval, window, period

**Observation Instruction**:
The gateway-owned per-turn instruction delivered as a non-persisted system reminder for a silent round (an `observer` turn, and a `passive` conversation's ordinary catch-up). It tells the model it is a silent notetaker that must not reply in chat, and to use its tools to record anything worth remembering. It also tells the observer that most room chatter is not addressed to it — a message that is not directed at it needs no action, an unassigned task must not be carried out (a note that it was requested is fine), and the turn is better spent on any core task in its persona brief. An `active` room turn keeps the **Room Instruction**; a `passive` mention round uses the **Mention Instruction** instead. Selected by `composeSystemReminder(mode, kind, mentioned)` in `chat-format.ts`.
_Avoid_: observer prompt, silent prompt

**Mention Instruction**:
The gateway-owned per-turn instruction delivered for a `passive` conversation's **mention** round, telling the model it has been mentioned and must reply to the last message as well as observe. See **Observation Instruction**.
_Avoid_: reply prompt, at-mention prompt

**Mention Detection**:
The adapter-side stamping of `AdapterMessage.mentionsBot` — true when an inbound message `@`-mentions the bot's own identity, computed from Matrix `content['m.mentions'].user_ids.includes(config.userId)`. Only the adapter holds `config.userId` and sees raw event content, so detection lives there. v1 is `m.mentions` only (a plain-text fallback is deferred; a missed mention degrades to the normal **Catch-Up Cadence**, not to silence).
_Avoid_: mention parse, at-detection

**Mention Lift**:
The behaviour by which a `passive` surface replies on an `@`-mention round while staying silent otherwise (and an `observer` ignores mentions entirely). It is **kind-agnostic** — there is no room/DM guard — so a `passive` **DM** bot replies only if explicitly `@`-mentioned (rare; harmless). A mention-bearing ingest requests an immediate catch-up; the periodic timer is unaffected.
_Avoid_: mention trigger, mention boost

**Surface Disposal**:
The optional `dispose(): Promise<void>` a control surface may implement. The engine calls it once for every instantiated surface at `GatewayEngine.stop()`, after adapters stop, so spawning surfaces terminate their live agents instead of leaking them. Implementations are idempotent and do not throw; the engine logs and swallows any failure.
_Avoid_: teardown, cleanup, destroy

**Allowed Senders**:
An optional per-conversation allowlist (`allowedSenders: string[]`) enforced by the engine at dispatch time. When set, only listed `senderId`s match the conversation; other senders fall through to the wildcard. Unset means every sender is allowed. Authorization lives at the conversation level, never inside a surface.
_Avoid_: ACL, permission list, access list

**Loop Guard**:
The engine's per-surface bot-loop circuit breaker (`loop-guard.ts`). The Matrix adapter drops only its **own** `userId` from inbound, so one bot's post is ordinary inbound for every other bot in the room; two `active` bots can drive each other without end. The guard counts consecutive inbound **bot** messages per `(adapterId, conversationId)` and drops the message that would exceed the budget `K`. It runs as the **first** statement of `GatewayEngine.handleMessage`, above the batch path, so a dropped message makes no surface call and spends no tokens (the same effect as a **Discard Control Surface**). The counter resets on any non-bot inbound (including a missing sender). The bot id set is derived from `config.serviceAdapters[].config.userId`, plus the optional `config.loopGuard.extraBotIds` for cross-host peers. On by default (`enabled: true`, `maxConsecutiveBotTurns: 4`); a single-bot gateway cannot trip it, because the adapter drops its own `userId`. In-memory only — a restart clears the counter (accepted). One `warn` logs on the first trip; no notice is posted (a notice is itself inbound stimulus). It gates inbound dispatch only — not **Wake Tick** posts, the internal `postMessage` seam, or the **Injection API**.
_Avoid_: rate limiter, throttle, dedup, turn cap

**Mention Router**:
A control surface that watches for `!persona` mentions in a conversation and routes those messages to the specified persona. Falls through (unhandled) if no mention is detected, allowing other control surfaces to process the message.
_Avoid_: Mention handler, persona mention, dispatch surface

**Adapter Message**:
The internal message format used by the gateway. Contains the adapter ID, conversation ID, message text, optional sender information (`senderId?`/`senderName?`), and a required `conversationKind: 'dm' | 'room'` set by the adapter (only it knows group-ness). Service adapters translate platform-specific messages into this format.
_Avoid_: Gateway message, internal message, envelope

**Platform Ref**:
The opaque adapter-stamped reference to a message on its platform (`AdapterMessage.platformRef`, e.g. a Matrix event id). Stamped inbound by the adapter and returned outbound by `sendMessage` (so a post's own id is known too). **Inert for now** — it rides the **Chat Tag** header and the **Outbound Ledger** entries, and is the seam a future reaction/reply feature targets. Absent refs render as `-`.
_Avoid_: event id, message id, external id

**Inbound Image Attachment**:
An image a user attached to an inbound message, carried on `AdapterMessage.images` as a `DroneImageContent` (`{mimeType, data}` base64). The **Service Adapter** owns the byte fetch and the transport is platform-neutral; the **Control Surface** merges a batch's images and passes them to the agent, which appends them to the user turn. A Matrix `m.image` is always an attachment; an `m.file` is one only when its declared MIME type (or, failing that, its filename extension via `drone-core` `imageMimeForPath`) is an image type. Content with a `content.file` and no `url` is E2EE media: it is never decrypted and is surfaced as a visible notice instead of being silently dropped. An attachment alone starts a turn (the guard drops a message only when it has neither body text nor an attachable image). Gated by the **Media Config**; local spawn mode only (coordinator mode warns once and drops). See [ADR 326](../docs/adr/326-gateway-inbound-image-attachments.md).
_Avoid_: picture, file upload, media blob

**Media Config**:
The per-adapter inbound-media block `media: { enabled, maxBytes, maxImages }` in `adapter.json`, parsed warn-and-drop in `config/load.ts`. `enabled` (default `false`) gates the whole inbound-image path; `maxBytes` (default 20 MB, matching `session.maxImageSizeBytes`; `0` disables) caps a single attachment's size and is checked from the declared `info.size` before download; `maxImages` (default 20, matching `session.maxImagesPerMessage`) caps the images carried on one turn and is enforced surface-side. See [ADR 326](../docs/adr/326-gateway-inbound-image-attachments.md).
_Avoid_: image settings, attachment limits, media guard

**Chat Tag**:
The `[<message-id> from: Alice]` header line applied to each inbound turn by a spawning surface (via `chat-format.ts`), with the body on the following line(s). The name falls back `senderName → senderId → 'unknown'`; the ref falls back to `-` when the **Platform Ref** is absent. Applied in **both rooms and DMs**, with no toggle. Kept in the surface (not the engine) so `swarm-console` still sees raw `swarm.` lines.
_Avoid_: Speaker prefix, username label, attribution

**Snapshot Store**:
A per-adapter SQLite store (`gateway-state-store.ts` over the adapter's `dataPath` DB) holding one **Portable Context** snapshot per `(adapter_id, conversation_id)`, latest-wins (ADR [319](../docs/adr/319-gateway-adapter-scoped-scheduling.md)). A spawning surface exports the agent's context after every completed round and saves it here; on the next spawn (idle/death re-spawn or gateway restart) it restores the snapshot into the fresh agent **before** the first round. This is the continuity path that lets one rolling context run indefinitely (compaction is the counterweight to payload growth). **Absent when the adapter has no `dataPath`** — continuity is then disabled (one startup warning). The stored snapshot is already disclosure-free (the capability strips the continuation reminder on export).
_Avoid_: checkpoint store, context cache, session DB

**Outbound Ledger**:
A per-adapter SQLite table (`gateway-state-store.ts`) recording messages the gateway posted on the agent's behalf via the **Injection API** — posts dropped by the adapter's self-echo filter, so the agent would otherwise have a hole in its own history. Rows survive a gateway restart; the next user turn drains **all** pending rows into an inline preamble (own header line + body, carrying the **Platform Ref**) and deletes them **only after** the round succeeds. Agent replies are not recorded (they are already assistant turns in context). **Absent when the adapter has no `dataPath`**.
_Avoid_: outbox, sent log, message journal

**Message Batcher**:
The engine's per-conversation coalescer (`batcher.ts`). When a message resolves to an **exact** conversation whose **sole** surface defines `handleBatch`, the message is buffered and the flush timer is (re)armed for the **Batch Debounce**. On flush the buffer is dispatched as **one** turn through the conversation's serial tail, and one merged reply is posted. Every other case (the wildcard, non-batch surfaces, multi-surface conversations) keeps the immediate per-message path.
_Avoid_: Coalescer, debouncer, aggregator

**Scheduled Wake-up**:
A one-time reminder a `persona-assignment` agent sets for itself (ADR [270](../docs/adr/270-gateway-agent-self-scheduling.md)). An enabled agent gets three `extensions__drone-gateway__schedule_*` tools (left unmounted) and a `# Scheduled Wake-ups` guidance fragment, injected on `sessionStarted`. A valid `schedule_wakeup` call (a required `note`, plus `dueAt` ISO-8601 or a relative `delayMs`) inserts a durable row (`scheduled_wakeups`, keyed by `(adapter_id, conversation_id)`) into the adapter's `dataPath` database. Injection and readiness are scoped to the `(adapterId, conversationId)` the session reports in its **Extension Hint** (ADR [319](../docs/adr/319-gateway-adapter-scoped-scheduling.md)). **Absent when the adapter has no `dataPath`** (one warning), and the feature is off unless `controlSurfaces[].config.schedule.enabled` is `true`.
_Avoid_: timer, alarm, cron job

**Wake Tick**:
The per-surface polled interval (`DEFAULT_WAKEUP_TICK_MS`, 15 s, a module constant — not configurable) that fires **due** wake-ups oldest-first. Each wake runs an ordinary agent turn via `SessionLifecycle.send` with the **Wake Instruction**; the row is deleted once that send **resolves** (a reply is not required). A _thrown_ send keeps the row, increments `attempts`, and drops the row after `MAX_WAKEUP_ATTEMPTS` (3). The surface **claims** a row before the send (ADR [321](../docs/adr/321-gateway-wakeup-in-flight-claim.md)), so an overlapping tick never fires the same row twice; the claim is **in memory only** (one set per adapter's store, cleared on a restart), so a row that is still pending after a restart fires again. A **deliverable round**, so its reply is posted in every **Surface Mode** through the engine's internal `postMessage` seam; the **No-Response Sentinel** and **Cancel Sentinel** still suppress the post. v1 is **local spawn mode only**.
_Avoid_: scheduler, ticker, heartbeat

**Batch Debounce**:
How long a batch waits for stragglers before flushing. Resolved as `controlSurfaces[].config.batch.debounceMs ?? config.batch.debounceMs` (gateway-wide) ?? a built-in default (500 ms). `0` disables the debounce (flush on the next tick). Inert in a multi-surface conversation, where surface `batch.debounceMs` is silently ignored (batching is single-surface only).
_Avoid_: batch window, coalesce interval

**No-Response Sentinel**:
The exact string `<<NO_RESPONSE>>` an agent replies with to decline to respond. A spawning surface checks the reply with an exact match modulo trim and, on a match, returns `{ response: null, handled: true }` so the engine posts nothing (and logs it distinctly). The sentinel and the **Room Instruction** that names it live together in the gateway (`chat-format.ts`), the single source of truth.
_Avoid_: silence token, mute marker

**Cancel Sentinel**:
The exact string `__CANCELLED__` a software-cancelled agent turn returns as its reply. A spawning surface filters it with an exact match modulo trim at the reply-decision site and posts nothing (logging it distinctly), in **every** mode — it must never leak to chat.
_Avoid_: abort token, cancel marker

**Room Instruction**:
The gateway-owned per-turn instruction delivered (only in a multi-user room) as a non-persisted system reminder, telling the model to decide whether a reply is warranted and naming the **No-Response Sentinel**. It rides the turn payload as `systemReminder`, which the agent's listen host queues via `queueSystemReminder` (drained as a `<system-reminder>`, never entering session history).
_Avoid_: group prompt, room prompt

**Coordinator Client**:
The HTTP client used by the gateway to communicate with the coordinator. It owns no transport: it takes a `CoordinatorFetch` in its constructor and sends every request through it. In practice that fetch is the **Swarm Extension** node's mTLS `getFetch()`, so the client authenticates with the gateway's own node identity and sends no Bearer token. Provides methods for spawning agents, listing beacons, and managing spawns.
_Avoid_: Coordinator API, coordinator proxy, coordinator connector

**Swarm Extension**:
The gateway's role when `coordinatorUrl` is set. The gateway registers with the coordinator as an extension node (ADR [256](../docs/adr/256-gateway-swarm-extension.md)) and speaks the beacon protocol over mTLS, so one connection and one trust path replace the old web-port-plus-token pair. v0 is a **sender**: the node carries spawn and management requests only, and it declares an empty capability manifest. It does not yet expose callable capabilities or ship a front-end bundle. One node per gateway process, started without blocking and registered in the background with retry, so the gateway serves conversations before the coordinator answers. Until the node exists, coordinator requests reject with `coordinator unavailable: gateway extension node not connected`.
_Avoid_: swarm connector, extension server, beacon mode

**Extension Hint**:
The value `<extensionId>:<adapterId>:<conversationId>` stamped onto every agent the gateway spawns, so the gateway can identify the sessions it caused and the adapter that owns each one. It goes to both spawn backends: coordinator mode forwards it as `config.extensionHint`, local mode appends `--extension-hint`. The prefix is the **Swarm Extension** id. Compose and parse live in `extension-hint.ts`; the parse splits the remainder on the first colon only (a conversation id contains colons). A hint with no adapter id is not schedulable. It is read by `ScheduleService.registerSession` (ADR [319](../docs/adr/319-gateway-adapter-scoped-scheduling.md)).
_Avoid_: agent tag, spawn label

**Pre-approval token**:
A one-time credential that pre-approves a remote node without manual approval (ADR [258](../docs/adr/258-pre-approval-tokens.md)). The gateway accepts `--pre-approval-token-path <path>` (both `=value` and ` value` forms); with the flag it performs a one-shot run — register, redeem, write `<dataDir>/coordinator-trust.json`, exit 0 — and does not serve. The token file is a sensitive credential.
_Avoid_: approval token, pre-auth token

**Injection**:
Outbound posting of text into a conversation by an external process (a cron job, CI hook, or script). It bypasses control surfaces entirely — the text is handed straight to the adapter's `sendMessage` — and it does **not** serialize on the conversation's dispatch tail, so it may interleave with a live agent turn.
_Avoid_: push, publish, post

**Injection API**:
The daemon's loopback HTTP control API (`POST /inject`, `GET /status`, `GET /conversations`), served by `ControlApiServer`. Disabled by default (`controlApi.enabled`); when enabled and no `token` is set, loopback callers are trusted. Typed errors map to statuses: unknown adapter/conversation → 404, conversation not opted in → 403, bad body → 400.
_Avoid_: control endpoint, admin API, injection endpoint

**Injection Target**:
A conversation whose file sets `injection: { enabled: true }`. These are the only conversations the **Injection API** will post to. The **Wildcard Control Surface** (`*`) is never an injection target — an `injection` block on `_default_.json` is ignored with a warning.
_Avoid_: injectable conversation, injection sink

**Agent Helper**:
The `drone-gateway-inject run-agent` subcommand. It spawns a local one-shot `drone-agent --once --output-json` child, writes a `{ type: "kickoff", task }` event to the child's stdin (then closes it), and injects the child's **final chat message** (the last `assistantMessage`) via the **Injection API**. With `--no-response-sentinel`, a final message equal to the **No-Response Sentinel** injects nothing and exits 0.
_Avoid_: runner, agent launcher

**Message Helper**:
The `drone-gateway-inject inject-message` subcommand. It injects a literal string via the **Injection API** with no LLM involved.
_Avoid_: poster, message sender

## Config Layout

```
~/.drone-gateway/
  config.json                         # Gateway-level settings
    coordinatorUrl: string            # Optional; required iff a loaded surface needs
                                      # the coordinator (a coordinator-mode spawner
                                      # or a swarm-console surface)
                                      # Presence ALSO enables the Swarm Extension:
                                      # with it the gateway is an extension node;
                                      # without it, a standalone chat agent runner.
    swarmExtension?: {                # Optional tuning for the extension node.
      id: string                      #   Default "drone-gateway".
      name: string                    #   Default "Drone Gateway".
      dataDir: string                 #   Default <configDir>/extension; resolves
                                      #   against the config dir, "~" expanded.
      requestTimeoutMs: number        #   Default 15000. Bounded coordinator fetch.
    }
                                      # coordinatorToken is REMOVED: a hard error
                                      # when present. The gateway authenticates with
                                      # its own mTLS node identity.
    idleTimeoutMs?: number            # Gateway-wide default INACTIVITY timeout
                                      # (ms) for spawning surfaces; resets on
                                      # activity + on each message; 0 disables.
                                      # Overridden per-surface (see below).
    controlApi?: {                    # Opt-in inbound control API for external-process
      enabled: boolean               #   injection. Disabled by default.
      host: string                   # Default 127.0.0.1 (loopback only).
      port: number                   # Default 8090.
      token?: string                 # Optional Bearer token; unset = trust loopback.
    }
    loopGuard?: {                     # Per-surface bot-loop circuit breaker (Loop Guard).
      enabled: boolean               #   Default true.
      maxConsecutiveBotTurns: number #   Budget K. Default 4 (K pass, K+1 dropped).
      extraBotIds: string[]          #   Extra bot ids for cross-host peers. Default [].
    }
    agentPath?: string                # For local spawn backend
  adapters/
    <adapter-id>/
      adapter.json                   # Adapter type, auth, platform config
        id: string
        type: string                 # "matrix", "telegram", "slack"
        homeserverUrl: string        # Matrix-specific
        accessToken: string
        userId: string
        deviceId?: string
        rooms?: string[]             # Allowlist; DMs always included
        dataPath?: string            # Path to SQLite database for the persistent
                                     # sync store (survives restart); the same
                                     # database backs the legacy-crypto
                                     # migration store. Does NOT persist
                                     # Rust-crypto E2EE keys. Also backs the
                                     # Snapshot Store and Outbound Ledger:
                                     # persona-assignment continuity is
                                     # DISABLED when this is unset (one
                                     # startup warning per adapter).
        encryption?: boolean         # Opt-in E2EE (default false). On Node the
                                     # Rust-crypto keys live in memory only, so
                                     # they are lost on restart.
      conversations/
        <conv-id>.json              # One file per conversation
          conversationId: string     # Canonical ID (not derived from filename)
          allowedSenders?: string[]  # Optional: only these senderIds match this
                                     # conversation; others fall through to the
                                     # wildcard. Unset = every sender allowed.
          injection?: { enabled: boolean }  # Opt this conversation into external-process
                                            # injection. Not allowed on _default_.
          controlSurfaces: [
            { type: "persona-assignment", personaId: "...",
              config: {
                targetBeaconId: "other-beacon",  # optional; ITS PRESENCE SELECTS
                                                  # coordinator mode. Absent = local
                                                  # mode. Only a spawning surface
                                                  # may set it.
                workingDir: "/srv/bots/me",       # optional; local: any path,
                                                  # coordinator: must be a
                                                  # beacon spawnRoot. Absent =
                                                  # mode default.
                lifecycle: { idleTimeoutMs: 1000 }, # optional; 0 disables
                batch: { debounceMs: 500 }        # optional; 0 disables the
                                                  # debounce. Single-surface
                                                  # conversations only.
                mode: "observer",                 # optional; "active" (default)
                                                  # | "passive" | "observer".
                                                  # An invalid value is a load
                                                  # error. See Surface Mode.
                catchUp: { intervalMs: 900000 }   # optional; catch-up cadence
                                                  # for passive/observer. 0
                                                  # disables. Inert in active.
              } },
            { type: "swarm-console" },
            { type: "discard" }
          ]
        _default_.json              # Wildcard catch-all (convId = "*")
```

## Architecture Contract

```
Matrix event ──(adapter: ONLY thing that knows room vs DM vs *)──▶ AdapterMessage{
  adapterId, conversationId, text, senderId?, senderName?, conversationKind }
        │
        ▼  engine: perAdapter[adapterId] = Map<convId, ControlSurface[]>
  exact convId? → try in order (first-match-wins)
  else "*" present? → try wildcard in order
  else → unhandled (drop, logged)
        │  surface is invoked ONLY for its own conversation
        ▼
  Dedicated ControlSurface instance (created once at start())
   • never re-checks msg.conversationId
   • reads text + (optionally) senderId/senderName as "decorations"
```
