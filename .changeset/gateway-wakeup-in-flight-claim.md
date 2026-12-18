---
'drone-gateway': patch
---

drone-gateway: the Wake Tick can no longer fire one wake-up row more than once. `fireDue` claims a row before it runs the wake, and it skips a row that is already claimed. The claim is an in-memory set for each adapter. `remove` clears the claim. `fireDue` catches a throw, logs it, and continues. (ADR 321, DRONE-GW-BUG-014).
