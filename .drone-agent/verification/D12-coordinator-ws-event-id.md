PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619

DEFECT: D12 / D12-coordinator-ws-event-id
CLAIM: publishEvent/publishMutationEvent send no event id; the UI synthesizes
local ids; a REST fetch can clobber a live WS event.
SOURCE: memory `followup-coordinator-ws-event-ids`
CLAIM DATE: updated 2026-09-09 (created 2026-09-08)
ANCHOR: drone-coordinator/src/ws-pubsub.ts:37 (publishEvent), :81
(publishMutationEvent); UI type drone-coordinator-ui/src/lib/types.ts:257
(WsEventMessage); consumer drone-coordinator-ui/src/pages/session-detail.tsx
(:140 REST setEvents, :154 WS sub, :178 synthesized id).
INSTRUMENT: (a) cat drone-coordinator/src/ws-pubsub.ts; (b) awk NR 250-270 of
lib/types.ts; (c) awk NR 125-205 of session-detail.tsx (the fetch +
WS-subscribe + merge); (d) grep WsEventMessage across the UI pages.
READING: ws-pubsub.ts:42-47 payload =
`const message = JSON.stringify({ type: 'event', sessionId:
                 event.sessionId, eventType: event.eventType, payload: event.payload });`
-> no `id` field. publishMutationEvent (:81) just wraps publishEvent.
lib/types.ts:257-262 WsEventMessage = `{ type: 'event'; sessionId:
               string; eventType: string; payload?: unknown }` -> no id.
session-detail.tsx:140 `setEvents(data);` (mount-time REST fetch,
unconditional overwrite). :154 `const unsub = subscribe('event', ...)`
appends via :175 `setEvents(prev => [...prev, { id: ws-${(localEventIdRef.
               current += 1)}, ... }])` -> UI-synthesized local id.
VERDICT: CONFIRMED-OPEN
EVIDENCE: drone-coordinator/src/ws-pubsub.ts:42-47 (payload has no `id`);
drone-coordinator-ui/src/lib/types.ts:257-262 (type has no `id`);
drone-coordinator-ui/src/pages/session-detail.tsx:140 `setEvents(data);`
(REST overwrite) vs :178 `id: `ws-${(localEventIdRef.current += 1)}``
(WS append into prev). No id-based dedupe anywhere.
FIX INPUTS: (1) The WS payload carries `{ type, sessionId, eventType, payload }` only;
an id must be added in ws-pubsub.ts publishEvent.
(2) publishMutationEvent has 30 call sites across 7 src files
(routes/wiki.ts, routes/extensions.ts, routes/beacons.ts,
routes/pre-approval-tokens.ts, routes/swarm.ts, beacon-ws.ts,
session-displacement.ts) — sweep before changing the payload shape.
(3) session-detail's REST fetch at :140 is an unconditional `setEvents(data)`;
its WS handler appends with `setEvents(prev => ...)`. So a REST fetch that
lands after a WS append overwrites the whole array — overwrite-by-source,
not merge.
(4) The live-chat path (view === 'chat') uses setLiveChatItems with the
server-provided feedItem.id and is NOT affected by the raw-events overwrite;
the id-synthesis (ws-N) is only on the raw `events` array.
NOTES: Memory says "17 call sites"; current source has 30 in drone-coordinator/src
(memory is stale on the count — the defect itself is unchanged). Other
WsEventMessage consumers (topology.tsx, beacon-detail.tsx, sessions.tsx)
only read eventType/payload for refetch/state, so they do not depend on an
id; session-detail is the only page that keys WS events, and it keys with
the synthesized local id.
