---
tags:
  [
    decision,
    drone-gateway,
    drone-agent,
    matrix,
    adapter,
    image,
    attachment,
    media,
    transport,
    adr,
  ]
related:
  [
    decisions/059-matrix-adapter.md,
    decisions/268-gateway-outbound-message-splitting.md,
  ]
---

# 326: Inbound image attachments for drone-gateway

**Status**: Implemented (2026-12-14) · **Branch**: `feat/gateway-inbound-image-attachments`

**Summary**: The gateway dropped inbound images. `matrix.ts` read only `content.body`, so an `m.image` event became its caption and an image with no caption was dropped with no log. The agent side already had a full user-turn image path (`DroneImageContent`, `sessionManager.appendUserMessage(content, images?)`, the describe/present/budget pipeline); only the transport between the two was missing. This ADR carries the bytes across that transport.

## Context

A user could not attach an image in a Matrix message and have an agent see it. The drop happened at the adapter (`matrix.ts:295` read `content.body`; `msgtype`, `url`, and `file` were never inspected), and the whole downstream chain was text-only: `AdapterMessage.text` → `formatChatTurn` → `persona-assignment.runTurn` → `lifecycle.send` → `spawnBackend.sendMessage` → the NDJSON `{type:'chat',message,systemReminder?}` (local) event. There were nine silent drop points in all.

On the agent side everything needed already existed: `DroneImageContent {mimeType, data, description?}`, `appendUserMessage(content, images?)`, the `capImages` helper, `session.maxImagesPerMessage` (20), `session.maxImageSizeBytes` (20 MB), and `image-mime.ts` as the single source of truth for image MIME types. The missing pieces were a param on `sendUserMessage`, an `images` field on the NDJSON `chat` event, and the adapter's byte fetch.

## Decision

**D1 — Inbound only, adapter-agnostic carrier.** `images?: DroneImageContent[]` is added to `AdapterMessage`. The adapter owns the byte fetch; the seam is platform-neutral so future adapters (Telegram, Slack) reuse it.

**D2 — Base64 in-band via the existing `DroneImageContent`.** No temp files. The bytes ride the existing NDJSON `chat` event as an `images` field.

**D3 — Local spawn mode only.** `CoordinatorSpawnBackend.sendMessage` accepts the options, warns once per process when images arrive, and drops them (the coordinator receive path is not implemented). The warning is deliberate: a silent drop is the defect this ADR exists to remove.

**D4 — MIME classification.** `m.image` is always an image; its MIME type is the declared `info.mimetype` when it is `image/*`, else the filename extension via `imageMimeForPath`, else a safe `image/jpeg` default. `m.file` is an image only when its type says so: the declared `info.mimetype` wins when present, and the filename extension is consulted only when no type was declared.

**D5 — E2EE media deferred, never silently dropped.** Content with `content.file` and no `content.url` is encrypted; the adapter appends a visible notice to the turn text and marks the message as turn-bearing. E2EE media is never decrypted.

**D6 — Other media stays text.** `m.audio`, `m.video`, and non-image `m.file` are delivered exactly as today (the caption string), with no marker.

**D7 — No room/DM difference.** An attachment is handled identically in a room and a DM.

**D8 — An attachment alone starts a turn.** The guard drops a message only when there is neither body text nor an attachable image (nor an E2EE notice).

**D9 — Per-attachment size cap checked before download.** `media.maxBytes` defaults to 20 MB (matching `session.maxImageSizeBytes`). The adapter checks the declared `info.size` before fetching; `fetchImageBytes` re-checks the `content-length` header and the actual byte length as defence in depth. `0` disables the cap.

**D10 — Per-turn image cap.** `media.maxImages` defaults to 20 (matching `session.maxImagesPerMessage`). The surface enforces it on the whole turn, not per message.

**D11 — Config lives in `adapter.json` under `media`.** `media: { enabled, maxBytes, maxImages }`, parsed warn-and-drop in the style of `parseControlApi`/`parseLoopGuard`. `enabled` defaults to `false`; an absent or invalid block yields the defaults.

**D12 — No MIME allowlist config.** `drone-core/src/image-mime.ts` is the single source of truth for which extensions are images.

**D13 — The agent seam is positional.** `sendUserMessage(prompt, onEvent?, images?)`. `expandAndAppend(content, images?)` merges caller-supplied images FIRST, then `@`-reference images, then applies one `capImages`, so the cap keeps explicitly attached images ahead of reference images.

**D14 — Ordered emission per conversation.** The Matrix adapter keeps a per-conversation promise tail (`OrderedEmitter`) so a download that finishes ahead of an earlier one still emits in arrival order. This mirrors the single-flight discipline of `LocalSpawnBackend.pending`.

## Alternatives considered

- **Temp files / a side channel for the bytes.** Rejected: base64 in-band through `DroneImageContent` reuses the existing wire representation and needs no cleanup or cross-host file sharing.
- **Enabling the coordinator path now.** Rejected: the coordinator receive path does not exist; shipping a half-path would be worse than a clear, logged deferral.
- **A MIME allowlist in config.** Rejected: `image-mime.ts` is already the single source of truth, and a second list would drift.

## Consequences

- A user can attach an image (with or without a caption) to a Matrix message and the agent's turn carries the bytes as a `DroneImageContent`.
- Non-vision targets receive a model-generated description through the existing describe/present pipeline (unchanged).
- Coordinator-mode gateways will not carry images; each gateway process logs one warning the first time an image arrives.
- A media failure (too large, download error, E2EE) degrades to a text turn with a visible notice, never a silent drop.
- Files: new `drone-gateway/src/adapters/matrix-media.ts`, `drone-gateway/src/image-cap.ts`; changed `drone-gateway/src/{types,spawn-backend,local-spawn-backend,coordinator-spawn-backend,engine}.ts`, `drone-gateway/src/config/load.ts`, `drone-gateway/src/adapters/matrix.ts`, `drone-gateway/src/surfaces/{types,lifecycle,persona-assignment}.ts`; changed `drone-agent/src/runtime/conversation-service.ts`, `drone-agent/src/interactive.ts`, `drone-core/src/plugin-system.ts`, `drone-agent/src/tui/types.ts`; plus tests. No `drone-core` data-type change (`DroneImageContent` and `imageMimeForPath` already existed).
