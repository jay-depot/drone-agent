---
'drone-gateway': patch
'drone-agent': patch
'drone-core': patch
---

drone-gateway: inbound image attachments (ADR 326). A user can now attach an image to a Matrix message and the agent's turn carries it as a `DroneImageContent`. The adapter fetches the bytes (base64 in-band, no temp files) and the surface merges a batch's images onto the turn; a caption-less image still starts a turn, and E2EE media or an oversize image shows a visible notice instead of being dropped in silence. New per-adapter `media` config block `{ enabled: false, maxBytes: 20971520, maxImages: 20 }`. Local spawn mode only (coordinator mode warns once and drops). `drone-agent` widens `sendUserMessage` to `(prompt, onEvent?, images?)`.
