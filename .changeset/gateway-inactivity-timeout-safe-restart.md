---
'drone-gateway': patch
---

drone-gateway: the idle timer is now an inactivity timer. It resets on any activity and on any message, and it fires only after total silence. A hard cap (`TURN_HARD_CAP_MS`, 3600000 ms) bounds one turn. The config key `idleTimeoutMs` (default 300000, `0` disables) controls the timer. A new `onActivity` seam reports activity. `killSession` is preemptive and off the tail, and each session delete is identity-guarded. A restart notice posts where a reply of that round would post. (ADR 323).
