DEFECT: D14 / D14-inbound-media
PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: an `m.image` event is reduced to `content.body` and the bytes are dropped; the whole pipeline is `text: string` only.
SOURCE: wiki `drone-gateway-inbound-media-is-silently-dropped` (coordinator scope)
CLAIM DATE: 2026-12-14 (page updated 2026-12-14T22:54:04Z; read-only code survey)
ANCHOR: drone-gateway/src/adapters/matrix.ts:331-402 (the m.room.message handler; `content.body` at :333, drop guard at :341,
`images` attach at :434-452); the new classifier drone-gateway/src/adapters/matrix-media.ts;
the carrier type drone-gateway/src/types.ts:52-87 (`images?: DroneImageContent[]` at :86);
surfaces/persona-assignment.ts:108-116; spawn-backend.ts:20; local-spawn-backend.ts:322;
coordinator-spawn-backend.ts:124-131.
INSTRUMENT: `rg -n "m.image|msgtype|content.url|mxc|body" drone-gateway/src/adapters/matrix.ts`;
`ls drone-gateway/src/adapters/` and `ls drone-gateway/src | grep -i image`;
`rg -n "mxcUrlToHttp|getContent" drone-gateway/src`; read of matrix.ts:320-500;
read of docs/adr/326-gateway-inbound-image-attachments.md (Status: Implemented 2026-12-14).
READING: ADR 326 WAS EXECUTED for the local path. The drop no longer happens.
matrix.ts:333 still reads `const body: string = (content?.body as string) || '';` BUT the guard at :341 is now
`if (!body && !attachable && !hasNotice) return;` — i.e. an attachment alone keeps the event (ADR D8).
matrix.ts:334-339 calls `classifyAttachment((content ?? {}) as MatrixContentLike)` when `this.media.enabled`.
matrix.ts:420-452 `attachImages`/fetch path: `await fetchImageBytes(this.mediaFetch, attachment.mxcUrl, maxBytes)`
then returns `{ ...base, text: appendNotice(...), images: [{ mimeType: attachment.mimeType, data }] }`.
matrix.ts:471-484 `mxcUrlFor` calls `this.client?.mxcUrlToHttp(...)` — the symbol the memory said had 0 hits.
The carrier now HAS a slot: types.ts:86 `images?: DroneImageContent[];` (comment :81-85 "Inbound image attachments
fetched by the adapter and carried in-band as base64").
The turn is no longer string-only: persona-assignment.ts:108 `const mergedImages = messages.flatMap(m => m.images ?? []);`,
:109 `capImages(mergedImages, ctx.maxTurnImages)`, :116 `if (images.length > 0) sendOpts.images = images;`.
spawn-backend.ts:20 `images?: DroneImageContent[];`; local-spawn-backend.ts:322 emits `images` on the NDJSON chat event.
PARTIAL, NOT FULL: two paths are deliberately still text-only, and both are documented deferrals in ADR 326:
(a) COORDINATOR MODE drops images with a one-time warning — coordinator-spawn-backend.ts:124-131:
`if (opts?.images?.length && !this.warnedImagesDropped) { ... logger.warn('Inbound image attachments are not supported in coordinator spawn mode; dropping N image(s)...') }` (ADR D3).
(b) E2EE media is never decrypted — it appends a visible notice and marks the turn (ADR D5).
The media path is also gated by config `media.enabled` (default false per ADR D11): `this.media.enabled ? classifyAttachment(...) : undefined`.
VERDICT: PARTIAL
EVIDENCE: drone-gateway/src/types.ts:86 — `images?: DroneImageContent[];`
drone-gateway/src/adapters/matrix.ts:341 — `if (!body && !attachable && !hasNotice) return;`
drone-gateway/src/adapters/matrix.ts:434-441 — `const { data, bytes } = await fetchImageBytes(this.mediaFetch, attachment.mxcUrl, maxBytes);`
drone-gateway/src/adapters/matrix.ts:471-472 — `private mxcUrlFor(mxcUrl: string): string { const url = this.client?.mxcUrlToHttp(`
drone-gateway/src/coordinator-spawn-backend.ts:124-128 — images dropped with a warn.
docs/adr/326-gateway-inbound-image-attachments.md:24 — "**Status**: Implemented (2026-12-14)".
FIX INPUTS: (none — the local inbound path is implemented; the claim as written is superseded.) If the coordinator path is ever
wanted: `CoordinatorSpawnBackend.sendMessage` currently discards `opts.images` (coordinator-spawn-backend.ts:124-131)
because the coordinator receive path is not implemented (ADR 326 D3, alternatives). No further drop points remain on
the local path; `mxcUrlToHttp` is now used (matrix.ts:472).
NOTES: THE ORIGINAL CLAIM IS NO LONGER TRUE AS STATED. "an m.image event is reduced to content.body and the bytes are dropped"
was correct on 2026-12-14 but ADR 326 (same day) added the byte path. The memory's claim that `mxcUrlToHttp` had
"0 hits" is now FALSE — it is at matrix.ts:472 (and matrix-media.ts documents the content shape).
Sub-claims, each checked: (1) "reduced to content.body" — REFUTED for m.image with media.enabled (bytes fetched, :434);
(2) "bytes dropped" — REFUTED for local spawn, TRUE for coordinator mode (deferred, warned) and for E2EE (deferred);
(3) "whole pipeline is text:string only" — REFUTED (types.ts:86, spawn-backend.ts:20, local NDJSON `images` at :322,
persona-assignment merge at :108-116).
Gated by `media.enabled` default false (ADR D11) — worth flagging: the fix is present but off by default, so a gateway
with default config still drops the bytes (silently at the adapter, since the classify branch is skipped).
