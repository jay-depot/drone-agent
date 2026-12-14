---
key: plan-gateway-inbound-image-attachments
tags:
  - plan
  - drone-gateway
  - drone-agent
  - images
  - attachments
  - vision
  - matrix
  - inbound
  - transport
created: 2026-12-14T23:06:09.218Z
updated: 2026-12-14T23:06:09.218Z
---

# Plan: Inbound image attachments for drone-gateway

Plan ID: plan-gateway-inbound-image-attachments
ADR: docs/adr/326-gateway-inbound-image-attachments.md
Status: ready for execution (grilling complete, all decisions locked)

## Purpose

The gateway drops inbound images today. drone-gateway/src/adapters/matrix.ts:295 reads only content.body. An m.image event becomes its caption string. An image with no caption is dropped with no log. The agent side already supports user-turn images (DroneImageContent in drone-core/src/session-types.ts:63, sessionManager.appendUserMessage(content, images?) in session-manager.ts:91, plus the describe/present/budget pipeline). This feature connects the two. It is a transport problem, not a vision problem.

## Scope

In scope: inbound only. The Matrix adapter is the only adapter implementation. The turn transport (AdapterMessage, SendMessageOptions, the NDJSON chat event, the agent sendUserMessage) stays adapter-agnostic.

Out of scope (must stay out): outbound images; coordinator spawn mode (deferred, ADR 326 records it); E2EE media (content.file) - detect and show a notice, do not decrypt; audio/video; submitUserMessage and the swarm WS path.

## Locked decisions

- D1 Inbound only. images? goes on AdapterMessage. The adapter owns the byte fetch.
- D2 Base64 in-band through the existing DroneImageContent. No temp files.
- D3 Local spawn mode only. Coordinator mode warns once, then drops.
- D4 m.image is always an image. m.file is an image only if the MIME type is an image MIME type.
- D5 E2EE media deferred. Show a visible notice. Never drop in silence.
- D6 Other media types stay text. No marker.
- D7 No room/DM difference.
- D8 An attachment alone starts a turn. Guard: drop only if there is no body text and no attachable image.
- D9 media.maxBytes default 20 MB. The adapter checks the declared size before download. 0 disables.
- D10 media.maxImages default 20. The surface enforces it on the whole turn.
- D11 media: { enabled, maxBytes, maxImages } in adapter.json. Warn-and-drop parse.
- D12 No MIME allowlist config. drone-core/src/image-mime.ts is the only source of truth.
- D13 The agent seam is positional: sendUserMessage(prompt, onEvent?, images?).
- D14 The adapter keeps one promise tail per conversation. Downloads emit in arrival order.

## Files

New (gateway): src/adapters/matrix-media.ts (attachment classification, notice text, byte fetch, OrderedEmitter); src/image-cap.ts (capImages, turnImageOmissionMarker).

Changed (gateway): src/types.ts (AdapterMessage.images?, MediaConfig); src/spawn-backend.ts (SendMessageOptions.images?); src/surfaces/lifecycle.ts (forward images); src/surfaces/types.ts (SurfaceContext.maxTurnImages); src/surfaces/persona-assignment.ts (merge + cap turn images); src/local-spawn-backend.ts (NDJSON images); src/coordinator-spawn-backend.ts (warn + drop); src/adapters/matrix.ts (read attachment, download, emit in order); src/config/load.ts (parseMedia); src/engine.ts (resolve maxTurnImages).

Changed (agent): src/runtime/conversation-service.ts (widen sendUserMessage + expandAndAppend); src/interactive.ts (InputEvent.chat.images?, pass it); drone-core/src/plugin-system.ts (widen mirror); src/tui/types.ts (widen mirror).

No change: drone-core data types (DroneImageContent, imageMimeForPath already exist).

## Steps (17)

Step 0 prep: branch feat/gateway-inbound-image-attachments, record build + test baseline.
Step 1 types.ts: AdapterMessage.images?: DroneImageContent[]; add MediaConfig.
Step 2 spawn-backend.ts: SendMessageOptions.images?: DroneImageContent[].
Step 3 lifecycle.ts send: build sendOpts from systemReminder and/or images (both first-send and retry).
Step 4 local-spawn-backend.ts sendMessage: add images to the NDJSON chat object.
Step 5 coordinator-spawn-backend.ts: accept opts, warn once when images arrive, drop them.
Step 6 config/load.ts: parseMedia (defaults enabled false, maxBytes 20MB, maxImages 20), put config.media into the adapter config.
Step 7 new src/adapters/matrix-media.ts: classifyAttachment, formatBytes, attachmentMarker, encryptedNotice, tooLargeNotice, downloadFailureNotice, appendNotice, fetchImageBytes, OrderedEmitter.
Step 8 new src/image-cap.ts: capImages, turnImageOmissionMarker.
Step 9 surfaces/types.ts SurfaceContext.maxTurnImages; engine.ts resolveMaxTurnImages into the context.
Step 10 persona-assignment.ts runTurn: merge messages[].images, cap at ctx.maxTurnImages, add marker, pass to lifecycle.send. formatChatTurn unchanged (adapter puts the marker inside text).
Step 11 matrix.ts: read media config in ctor; guard becomes "drop only if no body and no attachable image"; emit via OrderedEmitter; add async enrichWithMedia (never throws).
Step 12 agent: widen conversation-service sendUserMessage (type + impl + forward) and expandAndAppend(content, images?) (passed images first, then @-ref images, then capImages); interactive.ts InputEvent.chat.images? + pass event.images; plugin-system.ts:533 and tui/types.ts:150 mirrors. Run pnpm -r run build after drone-core.
Step 13 gateway tests: matrix-media.test.ts, image-cap.test.ts (new); extend matrix-adapter, config-load, local-spawn-backend, session-lifecycle, coordinator-spawn-backend, persona-assignment-surface.
Step 14 agent tests: interactive-listen-images.test.ts, conversation-service-images.test.ts (new).
Step 15 docs: ADR 326 + docs/adr/index.md row; drone-gateway/CONTEXT.md terms; README.md media example; CHANGELOG.md; verify git diff --stat drone-core/ has no data-type change.
Step 16 review: check D1-D14, comment rules, no duplicated cap rule, no silent drop, file length < 750 (matrix.ts risk).
Step 17 check the work against the validation criteria (Section: Validation criteria).

Order: Step 0 -> 1 -> {2 -> (3,4,5); 6 -> 9; 7 -> 11}; 8 -> 9 -> 10; 12 independent; 1-11 -> 13; 1-12 -> 15; 1-15 -> 16; 1-16 -> 17. Steps 12/14 run in parallel with 1-11.

## Validation criteria

Build/types: (1) pnpm -r run build zero errors; (2) pnpm -r run typecheck zero errors; (3) LSP diagnostics empty for every changed file; (4) pnpm run lint zero errors (re-read files after Prettier).
Tests: (5) pnpm test passes; (6) every new source file has a test; (7) every new test names its discriminating assertion - prove it by reverting the guard.
Behaviour: (8) classifyAttachment returns image for m.image and for m.file with an image MIME; (9) returns encrypted for content.file with no url; (10) over maxBytes gives a notice and no images, bytes not read; (11) a caption-less image still starts a turn; (12) two images with different download speeds emit in arrival order; (13) coordinator mode warns once and sends no images; (14) the turn cap drops the excess and adds the marker; (15) git diff --stat drone-core/ shows no session-types.ts change.
Manual: (16) caption + marker + one image; (17) caption-less image still delivers a turn; (18) a PDF is text only; (19) an oversize image shows the notice and attaches nothing.

## Notes for the executor

- Adapter config is not validated today (loadAdapter passes restConfig through raw); parseMedia adds the media block only.
- onTimelineEvent is currently sync and emits via this.msgHandler?.(msg); it becomes tail-serialized via OrderedEmitter.
- Agent forward sites for sendUserMessage: conversation-service.ts:78 (type), :435, :651; interactive.ts:678; plugin-system.ts:533; tui/types.ts:150.
- AdapterMessage.images must survive MessageBatcher (it stores the objects) - it does.
- Next ADR number is 326.
