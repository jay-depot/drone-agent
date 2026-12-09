---
'drone-gateway': patch
---

drone-gateway: a per-surface bot-loop circuit breaker. The Matrix adapter drops only its own `userId` from inbound, so two bots in one room could drive each other without end. A new `loopGuard` config block (on by default, `maxConsecutiveBotTurns` default 4, optional `extraBotIds`) drops the inbound bot message that would exceed the budget before any turn runs, and resets on any human message.
