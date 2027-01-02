# 343 — Coordinator WS event ids and MCP per-server allowlist enforcement

**Status**: Implemented (2026-12-31, branch `fix/verified-defects-2026-12`)

## Context

Two verified defects, both of the same shape: a mechanism existed but nothing
read it.

**D12 — coordinator WS events carry no id.** `publishEvent`
(`drone-coordinator/src/ws-pubsub.ts`) emitted
`{ type, sessionId, eventType, payload }` with no id. The UI
(`drone-coordinator-ui/src/pages/session-detail.tsx`) synthesized a local id
(`ws-${n}`) and appended every WS event without a dedupe check. The REST fetch
was an unconditional `setEvents(data)`. A WS event that the REST baseline also
carried was listed twice. The stream mixes persisted rows (which already have
`swarm_events.id`) with transient notifications (which have none), so there was
no single id space.

**D8 — the MCP per-server `allowedTools` list does nothing.**
`mcp.servers.<id>.allowedTools` was read into `serverAllowlists`, a map that no
code consulted. The reconcile loop registered every discovered tool with no
allowlist check, so an excluded tool stayed visible in `runtime__list_tools`
and mountable. `filteredToolCount` was computed from the allowlist but the
allowlist did not bite.

## Decision

### D12 — assign an id, and merge by id

1. `publishEvent` takes an optional `id`. It emits `id: event.id ?? randomUUID()`.
   A persisted event passes its `swarm_events.id` row id; a transient event
   omits the id and gets a uuid. `randomUUID` comes from `node:crypto`.
2. `publishMutationEvent` threads the optional `id` through. The change is
   backward compatible: the existing call sites need no change.
3. `WsEventMessage` gains `id: string`.
4. The session-detail WS handler appends by id, and only when the id is unseen:
   `prev.some(e => e.id === eventMsg.id) ? prev : [...prev, next]`. The REST
   fetch stays as the baseline.

### D8 — enforce the allowlist where the tools are registered

1. The MCP plugin registers a server's tools up-front in
   `reconcileServerTools` (`drone-agent/src/plugins/mcp/index.ts`). The
   allowlist is applied **there**: only allowlisted tools are registered, and a
   tool that drops out of the allowlist is unregistered.
2. `filteredToolCount` is `tools.length - allowedTools.length`, the honest count
   of hidden tools.
3. `server_status` documents what each count means.

## Rejected

- **D12 (b): merge with a composite key.** A key of `eventType` + payload +
  arrival time mis-dedupes two genuinely distinct events of the same shape.
- **D12 (c): an id for React keys only.** Cosmetic: it fixes the warning, not
  the duplicate.
- **D8: delete the field.** It is public schema
  (`drone-core/src/config-types.ts`), and users set it.
- **D8: enforce at mount only.** The tool would still be advertised in
  `runtime__list_tools`. The allowlist must keep the mount invariant true: an
  excluded tool must also fail `runtime__mount_tool`.

## Why the list seam was not used for D8

The sibling persona `allowedTools` is enforced at the `runtime__list_tools`
seam in `drone-agent/src/runtime/plugin-engine.ts` (search `getFilteredTools`).
The MCP plugin cannot reuse that seam, because the engine owns it and it lives
outside this change's file scope. Registering only the allowed tools keeps the
mount invariant true with no engine change: a tool that is never registered
cannot be listed, and cannot be mounted.

## Consequences

- A WS event that the REST baseline already carries is not duplicated in the
  raw events view.
- The live-chat path is unchanged. It already keys by the server-provided
  `feedItem.id`.
- A tool excluded by a server's `allowedTools` never appears in
  `runtime__list_tools` and cannot be mounted. `mcp__server_status` reports one
  hidden tool for a server with `allowedTools: ['a']` and discovered tools
  `a` and `b`.
- A change to `allowedTools` takes effect at the next connect or reconcile. The
  reconcile unregisters the tools that drop out.
- The write-only `serverAllowlists` map is removed. The allowlist is applied at
  registration, so the map has no reader.
