---
tags:
  [
    decision,
    mcp,
    config,
    config-underlay,
    allowlist,
    secrets,
    masking,
    drone-core,
    drone-coordinator,
    drone-agent,
    adr,
  ]
related:
  [
    decisions/212-coordinator-config-pipeline.md,
    decisions/213-swarm-config-underlay-resolution.md,
    decisions/241-swarm-config-underlay-reactivity.md,
    decisions/251-enabledplugins-override-map-and-server-merge.md,
    decisions/209-stored-secrets-config-split.md,
    modules/drone-agent.md,
  ]
---

# 336: Distribute MCP server configs through the swarm config underlay

**Status**: Accepted — 2026-12-28 · **Plan**: project-memory
`plan-distribute-mcp-server-configs-via-underlay` · **ADR number**: 336 (next
after 335)

**Summary**: The coordinator could push some config keys to every connected
agent (the "config underlay"), but `mcp.*` was not on `UNDERLAY_ALLOWLIST`, so a
user had to edit `config.json` on every agent by hand. This adds
`mcp.servers.<id>` to the allowlist. The plan called the change "one array
element plus the UI mirror". That was wrong: three plumbing blockers sat
underneath, and the fix needed a new shared validation rule, deeper masking, a
live config read in the MCP plugin, and an `onLayersChanged` subscriber.

## Context

The swarm config underlay path is coordinator → beacon → agent. The coordinator
stores allowlisted entries, the beacon pulls them, and the agent applies them at
session start ([212](212-coordinator-config-pipeline.md),
[213](213-swarm-config-underlay-resolution.md)). The allowlist is one array in
`drone-core/src/config-keys.ts`, consumed by the coordinator's `PUT` route and by
the agent's injector.

Two properties made `mcp.servers.*` a natural fit: `mcp.servers` already merges
one level with whole-entry replacement ([251](251-enabledplugins-override-map-and-server-merge.md)),
and both credential paths (`${secret:NAME}` and `${VAR}`) already work for any
allowlisted key ([209](209-stored-secrets-config-split.md)).

## The three blockers the plan undercounted

Adding the array element was necessary but not sufficient.

1. **`applyLiveSectionsInto` dropped `mcp`.** The helper copied only
   `providers`, `llm`, `compaction`, and `session` onto the live shared config
   object, so the merged `mcp` value never reached a consumer.
2. **The MCP plugin captured `mcp` at register time.** `const mcpConfig =
   registration.getConfig().mcp` was held for the session and read at 18 sites,
   so a replaced live object would not be seen.
3. **The MCP plugin connected before the underlay applied.** The plugin connects
   servers in `onPluginsLoaded`; the swarm plugin applies the underlay in
   `onSessionStart`; `onPluginsLoaded` runs first. A hook reorder cannot fix
   this: both hooks fire once per process, and the engine ignores hook priority
   for `onSessionStart` (the priority sort applies to `onShutdown` only). This is
   the same constraint [241](241-swarm-config-underlay-reactivity.md) recorded
   when it rejected a hook reorder for the llm broker.

## Decision

**D1 — Masking extends inside an MCP server entry.** `maskSecretValue` walked
only top-level `apiKey`-style keys, so a credential inside `headers`, stdio
`env`, or `auth.clientSecret` would leak on `GET /config`. A new
`maskMcpServerEntry` masks all `headers` and `env` values when the row is
`secret: true`, masks a `headers` value whose name is a credential name
(`Authorization`, `*-token`, `*-key`, `x-api-key`) on any row, and masks
`auth.clientSecret` always. `auth.clientId` is not a secret. The docs state the
rule: use a template for a credential, not a literal.

**D2 — `mcp.servers.*` is on the allowlist, whole-entry only.** The coordinator
`PUT` accepts exactly `mcp.servers.<id>`. A deeper key is refused with HTTP 400,
because `mcp.servers` merges whole-entry and a partial write would produce an
entry that cannot connect. `mcp.enabled` stays local (the pattern does not match
it).

**D3 — Both credential paths are allowed.** `${secret:NAME}` (coordinator
resolved, memory-only on the beacon) and `${VAR}` (resolved in the agent
process). No new machinery.

**D4 — Remote servers only.** A distributable entry must be a `streamable_http`
entry with a non-empty `url` and no `command`/`args`. A stdio entry is refused by
the coordinator and dropped by the agent. Reason: a distributed stdio entry makes
every agent run a command. This is footgun avoidance, not a threat boundary — the
swarm has one user.

**D5 — One shared rule, two call sites.** A new `checkDistributableMcpEntry` in
`drone-core` carries D2 and D4. The coordinator calls it in `PUT` (400 on
failure); the agent calls it in the underlay row loop (skip + once-per-key warn).
The agent call is required because the beacon's `GET /config` merges swarm-scope
rows and beacon-local rows into one flat list, so a beacon-local row is a second
door into the same path.

**D6 — `applyLiveSectionsInto` copies `mcp`.** The MCP plugin reads its config
through a live getter (not a register-time capture) and subscribes to
`configCap.onLayersChanged`. On the first fire only it connects servers the
underlay added, ADD-ONLY: it connects ids not already connected, and never
disconnects or reconnects. A later change takes effect at the next session start.
The `onPluginsLoaded` connect pass stays as the baseline, because in a session
without the swarm plugin `rebuild()` never runs and `onLayersChanged` never
fires.

**D7 — Local config wins.** A local `mcp.servers.<id>: null` deletes a
distributed entry, and local disk beats the underlay for the same id (the disk
layers apply last in `rebuild()`).

## Consequences

- A user sets one MCP server entry in the coordinator UI and it reaches every
  connected agent at the next session start.
- A distributed entry adds a server. Removing or reconnecting a server
  mid-session is out of scope; a live reconcile is a follow-up.
- The UI's allowlist mirror (`config-completions.ts`) is hand-copied. A new
  parity test reads `drone-core`'s list as text and asserts the two match, so the
  copy cannot drift silently. **Follow-up:** move the mirror into a shared module
  so the copy disappears.
- `docs/agents/mcp-plugin.md` gains a "Distributed MCP Servers" section.

## Verification

- `checkDistributableMcpEntry` unit tests cover every rule branch.
- Coordinator `PUT` tests: deep key, stdio entry, missing url, non-object value,
  unparseable value, and a valid entry.
- Coordinator masking tests: headers, env, `auth.clientSecret`, `auth.clientId`,
  and a whole-value `${VAR}` template.
- Agent underlay tests: a dropped stdio row, a dropped deep key, an accepted
  valid row, and the unchanged `mcp.enabled` skip.
- Agent live-config test: `mcp` lands on the shared object.
- MCP plugin tests: a server present only in the underlay connects on the first
  fire; a second fire connects nothing new.
- UI parity test: the mirror equals `UNDERLAY_ALLOWLIST`.

## Note

The plan's S8 step said the "Known gap: per-server `allowedTools` is never
enforced" note in `docs/agents/mcp-plugin.md` was stale and should be deleted.
That instruction is **wrong**, and the note was kept. Verified in code:
`serverAllowlists.set(...)` is write-only, `allowedToolSet` only feeds the
consumer-less `filteredToolCount`, and the register loop registers every
discovered tool with no allowlist check. The note is accurate.
