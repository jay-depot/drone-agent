# 341 — Loud, terminal extension-protocol rejection and the tier rule at inject

**Status**: Implemented (2026-12-31, branch `fix/verified-defects-2026-12`)

## Context

Two defects share one cause: a rule that two code paths must agree on, where
the paths disagree or one path is silent.

**D3 — the version gate is silent.** The coordinator's `/ws/beacon` manifest
gate compares `manifest.protocolVersion` to `EXTENSION_PROTOCOL_VERSION` with a
strict `!==`. On a mismatch it logs a warning and `return`s. It sends nothing,
and it keeps the socket open. The node sets `admitted` only when an inbound
`event` frame arrives, so a mismatched node sits connected, never admitted, and
never told why, forever. The HTTP register gate
(`drone-coordinator/src/routes/beacons.ts`) already answers with a 400 and a
body; only the WebSocket gate is silent.

**D4 — the tier rule is implemented twice.** A capability has an `exposed`
tier: `mcp` (the default) or `ui`. A `ui` capability is for the coordinator UI
only. The coordinator checks the tier on the invoke route
(`drone-coordinator/src/routes/extensions.ts`) and answers 403. The inject path
(`resolveToolSelections` in `drone-coordinator/src/beacon-ws.ts`) never reads
`exposed`, so a `ui` capability is advertised into an agent's tool list and
only fails when the agent calls it. Two copies of one rule, and they disagree.

## Decision

**D3 — reject loudly and terminally (both halves).**

1. On a manifest version mismatch, the coordinator builds one `reason` string,
   logs it, sends an `error` frame
   (`{ type: 'error', code: 'PROTOCOL_VERSION_MISMATCH', message: reason }`),
   then closes that node's socket with code `4003` and the reason.
2. The client (`drone-swarm-common/src/extension-server.ts`) handles an inbound
   `error` frame (it logs `code` and `message`), and treats close code `4003`
   as terminal: it logs the reason and does not schedule a reconnect.

Rejected: close-only; frame-only. The defect is the silence, not the
strictness. Code `4003` follows the existing coded-close precedent (`4001`
unauthorized, `4002` not yet approved).

**D4 — one shared predicate, used at inject and at invoke.**

1. `isCapabilityCallableBy(capability, caller)` lives in
   `drone-core/src/extension-types.ts`. It returns
   `caller !== 'agent' || capability.exposed !== 'ui'`.
2. The inject path drops any selection whose resolved capability is `ui`-tier
   for an agent caller. It logs a warning that names the dropped capability and
   the extension. A name-only (unresolvable) selection passes through as
   before.
3. The invoke route uses the same predicate. The 403 and the code
   `CAPABILITY_NOT_AGENT_CALLABLE` stay.

Rejected: filter at inject only (two copies again — the very defect); filter
agent-side only (furthest from the trust boundary, and the payload would need
widening).

## Consequences

- A version-mismatched node stops retrying blind. It gets one error frame, one
  coded close, and one warning. The operator can see the cause in the log.
- A `ui`-tier capability no longer reaches an agent's tool list. The 403 stays
  as the second layer.
- The tier rule now has one definition. The coordinator, not the extension,
  decides what reaches an agent.
- An extension that declares a large compatibility range across future
  protocol versions still cannot negotiate: the gate is exact equality. A
  version range is a separate change.
- The reference extension (`drone-swarm-project`) keeps its own belt-and-
  braces filter on its side. It is not the guard.
