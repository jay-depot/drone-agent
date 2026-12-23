---
tags:
  [adr, drone-gateway, scheduling, extension-hint, sqlite, migration, bug-012]
related:
  [
    270-gateway-agent-self-scheduling.md,
    256-gateway-swarm-extension.md,
    249-gateway-outbound-ledger.md,
  ]
---

# 319 — Adapter-scoped scheduling and gateway state keys

## Context

One conversation ID can belong to more than one adapter. A shared Matrix room
(the Council room) is configured on both `matrix-druid` and `matrix-bard`. The
gateway injects the `schedule_*` tools into a session when it starts. The
injection failed in the shared room (DRONE-GW-BUG-012): the tools never
appeared, and every first turn stalled for the full readiness budget (~5 s).

The gateway learns which adapter owns a session from the **extension hint**.
The hint was `drone-gateway:<conversationId>` — it carried the extension id and
the conversation id, but not the adapter. So `ScheduleService.registerSession`
fell back to `findConversationAdapter`, which scans the config for an adapter
that declares the conversation. With two adapters declaring the room the scan
returned `ambiguous: true`, and the service refused the session rather than
guessing.

The same missing adapter dimension caused two more defects:

1. **The schedule-enabled set was a cross-adapter union.** `engine.start()`
   built one `Set<conversationId>`. If the room was schedule-enabled on adapter
   A but not on adapter B, B's session still passed the membership test and got
   schedule tools — tools that could never fire, because B's surface had no wake
   timer.
2. **The readiness gate was adapter-free.** `isReady(conversationId)` scanned
   every registered session's conversation. Adapter A's session unblocked
   adapter B's first turn before B's own session (which serves the turn) was
   registered.

ADR [270](270-gateway-agent-self-scheduling.md) assumed one adapter per
conversation. These defects are the counterexamples.

## Decisions

**D1 — The extension hint carries the adapter id.** The format is
`<extensionId>:<adapterId>:<conversationId>`. `drone-gateway/src/extension-hint.ts`
owns both the compose and the parse, so the rule exists in one place.

**D2 — The parse splits the remainder on the FIRST colon only.** A Matrix
conversation id contains colons (`!room:server`), so a plain `split(':')` would
corrupt it. A hint whose prefix does not match is `foreign` (another extension);
one whose remainder has no colon is `malformed`. Legacy two-field hints are not
supported: these ids are short-lived, so the compatibility surface is not worth
the ambiguity. A malformed hint is not schedulable and logs a distinct warning.

**D3 — The schedule service trusts the hint's adapter id.** It resolves the
adapter from the session that reported itself, not from a config scan.
`findConversationAdapter` and the `resolveAdapter` dependency are deleted. The
scan was also order-dependent (`matches[0]`), so even a single match was only
accidentally correct.

**D4 — The schedule-enabled set is keyed by adapter too.** `engine.start()`
builds `Map<adapterId, Set<conversationId>>`, so a room enabled on one adapter
never injects into another.

**D5 — The readiness gate is adapter-scoped.** `isReady(adapterId,
conversationId)` matches a `SessionRef` on both fields. The surface knows its own
`adapterId`, so `surfaceContext` binds it in the `scheduleReadiness` closure and
the `SessionLifecycle` call site is unchanged.

**D6 — The gateway state tables are keyed by (adapter_id, conversation_id).**
`context_snapshots`, `pending_outbound`, and `scheduled_wakeups` gain a required
`adapter_id` column, and their indexes include it. The stores bind the adapter id
at construction, so two adapters that share one `dataPath` cannot read or write
each other's rows. The store method signatures are unchanged.

**D7 — The migration backfills old rows losslessly.** SQLite cannot change a
primary key in place, so each table is rebuilt (create new, copy, drop, rename).
Every row in a given database file belongs to the adapter that owns it, so the
backfill stamps the owning adapter id. The adapter id is bound with a prepared
statement, never interpolated. A `PRAGMA table_info` guard makes the migration
idempotent; a fresh database already has the new shape, so every guard
short-circuits. The gateway database has no foreign keys, so the rebuild needs no
FK handling (unlike the coordinator's beacon migration).

**D8 — The surface id strings include the adapter id.** `persona-assignment`,
`swarm-console`, and `discard` built ids without the adapter, so two adapters on
one conversation produced the same string. Nothing keys on the surface id today,
but any future state keyed on it would silently merge the two adapters.

## Consequences

- The schedule tools inject in a shared room, and each adapter's sessions are
  independent for scheduling, readiness, and state.
- Without a `dataPath`, each adapter keeps its own database file. The
  `adapter_id` key additionally makes a shared `dataPath` safe.
- The version of the extension hint changes on the wire. Anything that reads a
  gateway hint (only the gateway's own `ScheduleService`) is updated with it.
- The DRONE-GW-BUG-013 fix (`nodeHandle` as the constructor's fourth argument)
  gains a regression test in `drone-gateway/test/index.test.ts`.
- `drone-gateway/test/extension-hint.test.ts` pins the compose/parse rule with a
  colon-bearing room id; `schedule-service.test.ts` pins the two-adapter
  selection, the adapter-scoped readiness, and the malformed-hint warning; and
  `gateway-state-store.test.ts` pins the migration and the per-adapter isolation.
