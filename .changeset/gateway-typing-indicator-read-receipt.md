---
'drone-gateway': patch
---

drone-gateway: the typing indicator and the read receipt now span the whole turn. The `ServiceAdapter` interface gains optional `setTyping` and `sendReadReceipt` methods. The engine calls `beginProcessing` at turn start and `endProcessing` at turn end. Typing is ref-counted for each adapter and conversation, and it refreshes every 15 s inside the Matrix expiry. An injected message does not start a turn, so it does not set the typing state. (ADR 324).
