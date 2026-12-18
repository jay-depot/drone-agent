---
'drone-core': patch
'drone-agent': patch
'drone-beacon': patch
'drone-coordinator': patch
'drone-swarm-common': patch
'drone-gateway': patch
---

A tools injection now confirms end to end. drone-core: `DroneSwarmCapability` gains `sendWsFrame`, the outbound partner of `registerWsHandler`. drone-agent: the extensions plugin sends an `injectionAck` after it registers the tools. drone-beacon: the beacon waits for the ack before it relays, and it answers 200 (applied) or 202 (not applied), never a 5xx. drone-coordinator: the coordinator awaits the beacon and reports the result to the node. drone-swarm-common: `injectTools` returns `Promise<{applied}>` with an 8 s timeout. drone-gateway: the gateway registers a session only inside the confirmation callback. A new session no longer waits the full ~5 s readiness timeout. (ADR 325).
