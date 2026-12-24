---
key: idea-tool-parameter-file-references
tags:
  - idea
  - roadmap
  - post-0.1.x
  - tool-params
  - mcp
  - deferred
created: 2026-12-23T03:43:45.856Z
updated: 2026-12-23T03:44:08.458Z
---

# Idea: file/buffer references in tool parameters (deferred until after 0.1.x)

## Status

Idea / research note. NOT a plan. Deferred until after the 0.1.x release line is done. Do not start before then.

## The idea

Give the model a way to pass a file — or any buffer — as a **reference** in place of an inline string in a tool parameter. The harness (drone-agent) resolves the reference to the actual bytes before dispatch, so the payload never enters the model's context or the token stream.

## Why it came up (2026-12-22)

Editing PR #176's description. The body was ~46 KB. The GitHub MCP server _has_ `mcp__github__update_pull_request` with a `body` param, but passing a 46 KB body inline means re-emitting all 46 KB through the token stream: expensive, and a single transcription slip corrupts the document. So the edit was routed around the MCP tool via a `curl` PATCH reading the body from a temp file — a workaround, not a fix. A first-class "pass a reference, not the payload" parameter would remove the trade-off.

It also fixes a **correctness** failure mode, not just cost: bytes retyped through the token stream can arrive silently corrupted. Known case: redmine-mcp-server — an agent base64-encoded a 3,232-byte PNG into a tool call; the tool output looked right (4,312 chars) but the call carried 4,280; every layer reported success and the stored file was corrupt. A reference can't be corrupted because the model never retypes it.

## Prior art (researched 2026-12-22)

The pattern is almost always a **harness or extension convention**, rarely a core protocol feature. Mechanism is always the same: the model emits a small reference (URI / opaque id / path / content hash), and the client/host resolves it to bytes before dispatch.

| System                    | Input (model→tool)                                                    | Output (tool→model)                           |
| ------------------------- | --------------------------------------------------------------------- | --------------------------------------------- |
| MCP (published spec)      | **none** — `tools/call.arguments` is plain JSON                       | `resource_link` content type (results only)   |
| MCP (experimental ext)    | `x-mcp-file` schema annotation + `upload_required` / MRTR round-trip  | download targets in result `_meta`            |
| Anthropic                 | Files API `file_id`, `container_upload` content block                 | `code_execution_output` blocks with `file_id` |
| OpenAI                    | `attachments: [{file_id, tools}]` on thread messages                  | code-interpreter container files              |
| Google Gemini             | `fileData.fileUri` vs `inlineData` bytes                              | —                                             |
| A2A protocol              | `FilePart { file: FileWithBytes \| FileWithUri }` (first-class union) | same type                                     |
| Claude Code / drone-agent | `@file` references — resolved in the **prompt**, not a tool arg       | —                                             |

**MCP is the outlier**: it has references on the _output_ side and historically nothing on the _input_ side. As of the published `2025-11-25` spec there is still no interoperable client→server file-upload primitive.

**Closest match to this idea**: the MCP File Uploads Working Group experimental extension `io.modelcontextprotocol/files` (blog post 2026-11-10, → SEP-3635, draft). Server marks the arg with `x-mcp-file` in `inputSchema`; the **client** fills the argument (the model doesn't have to); the tool is called with metadata only (`id`/`name`/`mimeType`/`size`), then the client PUTs bytes directly to a signed target, then retries with a `requestState` token. The model sees one tool call; bytes, URLs, and credentials stay out of context. Status: early draft, no reference implementation. SEP-2356 and SEP-2631 both **closed without merging**. Not something to depend on yet.

**Harness-local precedents** (no spec needed): LangChain Deep Agents offloads large tool results to `/large_tool_results/` and replaces inline base64 with content-addressed refs under `/blobs/<sha256>`, restoring real media before each model call. semos-agentura uses an `x-file` schema keyword resolved in a **pre-dispatch hook** — noting that resolving before dispatch makes the upload-vs-call race unrepresentable. Sift gateway stores the full result outside the prompt and returns a smaller reference.

## Design cautions

- Bind handles to **user + session + intended tool**; short expiry; one-time redemption.
- Use **server-minted/opaque** handles, not model-supplied URLs (SSRF / confused-deputy).
- A **digest** proves the bytes match a hash — **not** that the file is safe. Downloaded files stay untrusted.
- Model paraphrase of handles is real (one implementer needed fuzzy fallback matching).
- Inline `data:` URIs have nowhere to carry a digest, so corruption can't be declared on that path.
- Silent truncation is worse than an error — a truncated result convinces the model it has the full picture.

## Notes for whoever picks this up

Since drone-agent owns both ends of the harness (model-facing tool schema + dispatch), it does not have to wait for MCP to standardize. The smallest useful version is a schema annotation (e.g. `x-file` on a param) plus a pre-dispatch resolver that swaps the reference for bytes — and the existing `@`-reference expansion subsystem is adjacent prior art (see the wiki page on the input/reference surface).

**Adjacent prior art, but NOT the same surface.** The existing `@`-reference expansion (wiki page `ltm-drone-agent-input-and-reference-surface-2026-09`) resolves `@path` / `@skill:` tokens in the **user message** before it becomes a session turn — a _prompt_ surface, not a _tool-argument_ surface. This idea is the tool-parameter analogue: the reference travels in `tools/call.arguments` and is resolved by the harness before dispatch. The resolver/registry pattern is reusable (`reference` capability seeded by the engine, the `reference-expansion/` module, `resolveFileReference` / `resolveReferencePath`), but the integration seam is the **tool-call dispatch path**, not the conversation-service append sites where `@`-refs expand today.
