---
tags: [decision, gateway, error-containment, unhandled-rejection, bug-fix]
related:
  [
    268-gateway-outbound-message-splitting.md,
    232-gateway-surface-lifecycle-and-working-dir.md,
    270-gateway-agent-self-scheduling.md,
  ]
---

# 305 — Gateway dispatch errors are contained, and an unhandled rejection exits cleanly

**Status**: Implemented

## Context

`drone-gateway` dispatched every inbound chat message and every batched turn as
"fire and forget". Both dispatch sites started the work and attached no error
handler:

- `src/engine.ts` — the adapter's message handler: `void this.handleMessage(msg);`
- `src/engine.ts` — the batch flush: `void this.dispatchBatch(adapterConfig.id, convId, record, batch);`

The `runOnTail` helper keeps the conversation _tail_ healthy — it maps a rejected
result to `undefined` for the tail, so the next message on that conversation
still runs. But it **returns** the result to the caller, and nobody catches that
result. Node treats an unhandled promise rejection as fatal, so the process
exits.

A single failed send was therefore fatal. Example: the homeserver rejects an
oversize message with `413 M_TOO_LARGE`; the gateway exits; systemd restarts it;
every bot goes down with it. This happened on 2026-10-05 (a 413, which became a
restart loop) and again from 2026-10-21 to 2026-11-02 (the bard delivery outage,
twelve days). The _size_ fault is fixed by ADR 268; the _containment_ fault —
this one — was not.

There was also no `process.on('unhandledRejection')` handler in `src/index.ts`.
The file handled `SIGINT` and `SIGTERM` only, so any stray rejection anywhere in
the gateway killed the process.

## Decision

**D1 — Contain at a shared dispatch helper.** A new private
`runDispatch(adapterId, conversationId, fn)` runs one dispatch step and catches
any throw, logging `{ adapterId, conversationId, err }` at level `error` and
letting the conversation continue. Both dispatch sites are wrapped in it.

**D2 — Keep `runOnTail` inside the `fn`.** Message ordering stays serial (the
per-conversation tail is unchanged); the helper catches the _result_ of
`runOnTail`.

**D3 — Leave the two `void` call sites as they are.** The containment lives
inside `handleMessage` and `dispatchBatch`, not at the `void` sites.

**D4 — Contain only; do not retry.** A 413 is deterministic, and a network blip
is the transport layer's task. Delivery reliability is a separate feature.

**D5 — `shutdown` takes an exit code and guards re-entry.** It gains a
`shuttingDown` reentrancy guard, and its cleanup calls run in a `try`/`catch`, so
a throwing `stop()` still reaches `process.exit(code)`.

**D6 — A global `unhandledRejection` handler logs, cleans up, and exits 1.**
D1 contains the known failure classes; any rejection that still reaches the
global handler is a structural defect, so it must be loud and recoverable, not
silent. `SIGINT`/`SIGTERM` call `shutdown(0)`. No `uncaughtException` handler is
added.

## Consequences

- One bad reply no longer kills the gateway; other conversations and other
  adapters keep running.
- An unknown fault is visible (logged, exit code 1) instead of silent.
- Six tests cover the defect: three engine-side (a rejected send is contained,
  logged, and later messages still dispatch; the conversation tail stays usable;
  a failed batch flush does not poison the batcher) and three shutdown-path (the
  rejection handler cleans up then exits 1; the reentrancy guard drops a second
  shutdown; a throwing cleanup still exits 1). Tests 1 and 4 were proven to fail
  when the matching source change is reverted, so they discriminate.
- The gateway's test count moves 690 → 696.

## Related

- [268-gateway-outbound-message-splitting](268-gateway-outbound-message-splitting.md)
  — the _frequency_ half of the same incident family (splitting oversized
  messages); containment is the orthogonal _survivability_ half
- [232-gateway-surface-lifecycle-and-working-dir](232-gateway-surface-lifecycle-and-working-dir.md)
  — the `runOnTail` per-conversation serialization this change wraps
- [270-gateway-agent-self-scheduling](270-gateway-agent-self-scheduling.md)
  — the wake-up path already treats a _thrown_ send as a non-trigger (retry up to
  3); the same containment philosophy, applied to dispatch
