---
key: diagnosis-gateway-schedule-013
tags:
  - drone-gateway
  - bug-013
  - verified-fixed
created: 2026-12-11T17:11:26.585Z
updated: 2026-12-11T17:11:26.585Z
---

DRONE-GW-BUG-013 verified FIXED in the working tree (2026-12-11). `drone-gateway/src/index.ts:186-191` constructs `new GatewayEngine(config, backends, coordinatorClient, nodeHandle)` — nodeHandle is the 4th argument. Fix commit `d51bbbbd`. The original defect: the call site passed `(config, backends, coordinatorClient)`, so coordinatorClient landed in the `swarm` slot and `nodeHandle` was dropped; `engine.node` was always undefined, so `node.setHandlers()` never ran and `ScheduleService.registerSession` bailed on its absent-node guard. Introduced in `59720fc`; ADR 270 (`520a53d2`) added the 4th param and left the call site alone. The fix landed with NO regression test (1 file, +6/-1). Plan `plan-gateway-adapter-scoped-schedule-injection` adds one in `test/index.test.ts`.
