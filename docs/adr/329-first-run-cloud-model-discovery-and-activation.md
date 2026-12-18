---
tags:
  [
    decision,
    drone-agent,
    llm,
    first-run,
    openrouter,
    openai,
    anthropic,
    model-discovery,
    config,
    adr,
  ]
related:
  [
    decisions/155-provider-model-config.md,
    decisions/327-first-run-env-file.md,
    decisions/241-swarm-config-underlay-reactivity.md,
    flows/startup.md,
    modules/drone-agent.md,
  ]
---

# 329: First-run cloud model discovery and in-process activation

**Status**: Implemented (2026-12-18) · **Branch**: `rc/beta-1`

**Summary**: The first-run setup wizard for the three cloud providers (OpenAI, Anthropic, OpenRouter) had two defects. (1) The model list was a hardcoded five-entry OpenRouter list shown through a paging-less numbered prompt; it was stale. (2) The picked model did not work in the running session — the wizard wrote the config file correctly, but the live session still talked to `ollama`, and the status bar showed `developer/model` with no provider prefix. This ADR fixes both: the wizard discovers the catalog from the provider's own driver, the picker filters by typing, and the wizard activates the chosen provider in-process through a new reusable config seam.

## Context

`setupCloudProvider` (`drone-agent/src/first-run.tsx`) held a `models` array and a `defaultModelIndex` per provider. It wrote `llm.active` correctly (a 3-part `openrouter/anthropic/claude-3.5-sonnet`), so a **restart** worked. The running session did not, for four reasons:

- (a) `conversation.setModel(selectedModel)` was called with the BARE id. `parseModelSelection` (`drone-core/src/model-selection.ts`) splits on the FIRST slash, so `anthropic/claude-3.5-sonnet` read as provider `anthropic`; `activateProvider` then threw.
- (b) The chosen plugin (`openrouter`, `defaultEnabled: false`) was not registered — the engine was built before the wizard ran.
- (c) The provider ENTRY landed on disk only. The llm broker reads its in-memory config object, which never got the entry.
- (d) The display heuristic `raw.includes('/')` (status bar, startup log) misfired, so a slash-bearing model id rendered as `developer/model` with no provider prefix. This was the "saved as developer/model" the user saw; the config file was never wrong.

Every cloud protocol driver already implements `discoverModels` (OpenRouter `GET /models` needs no key; verified 477 models). The wizard did not use it.

## Decision

**D1 — Discovery from the provider's own driver.** The wizard calls `driver.discoverModels(entry)` on the provider's driver, not a hardcoded list. `DiscoveredModel` has no output-modality field; the default-highlight rule therefore uses the three available signals.

**D2 — Default highlight rule.** The first discovered model with `supportsTools === true`, an id that does not start with `~` (an OpenRouter alias), and an id with no `:` (a variant suffix). Falls back to the first model.

A live E2E against the OpenRouter catalog (`/models`, 477 models) exposed a gap in the plan's verified facts: `mapDiscoveredModel` (`openai-driver.ts`) populated contextWindow/maxOutputTokens/hasVision but NOT `supportsTools`, so D2's primary signal was inert for OpenAI/OpenRouter and the highlight degenerated to the first entry (a `~` alias). The OpenRouter payload carries `supported_parameters: [... 'tools' ...]` (419/477 models); the mapping now reads it into `supportsTools`. Vanilla OpenAI omits the field, so the flag stays absent (unknown). This populates an EXISTING `DiscoveredModel` field — it does not extend the type (still out of scope).

**D3 — Discovery failure is never a dead end.** On failure the wizard shows a small hardcoded seed list PLUS a freeform "type an exact id" escape, and warns.

**D4 — Type-to-filter picker.** The Ink `ModelPicker` gains type-to-filter (printable chars append to the query, Backspace removes the last char, Up/Down move within the filtered list, Enter selects the filtered highlight, a digit jumps only when the query is empty). The wizard uses it for ALL providers, including Ollama. The full catalog is shown (no list filtering by the wizard).

**D5 — In-process activation through a new reusable seam.** A new `applyLive(partial)` on `DroneConfigCapability` applies a partial config to the LIVE shared config object in place (the same allowlisted sections `rebuild()` touches: providers, llm, compaction, session) and then fires `onLayersChanged` subscribers. It reads and writes no disk. `rebuild()` and `applyLive` share one `applyLiveSectionsInto` helper — the four assignments are not copied. The wizard composes `engine.enablePlugin(id)` -> `configCap.applyLive({...})` -> `conversation.setModel(fullId)`.

**D6 — Literal key live, template key on disk.** The disk entry carries the `${ENV_VAR}` template (the config stays shareable; the literal key lives in the env file per ADR 327). The live entry carries the LITERAL key, because the in-memory entry bypasses parse-time `${VAR}` interpolation. Two entries are built from one builder.

**D7 — Full canonical identity everywhere.** Config, `setModel`, and display all use `<providerId>/<modelLocalId>`. The bare-id call is the bug; `setModel` and `parseModelSelection` are unchanged.

**D8 — `getActiveModelFullId` replaces the display heuristic.** `DroneLlmCapability` gains `getActiveModelFullId()`. The status bar (`tui/app.tsx`) and the startup log (`index.tsx`) use it instead of the `raw.includes('/')` heuristic.

**D9 — The config plugin honours `--config-dir`.** `configPlugin` becomes the factory `createConfigPlugin({ userConfigPath })`; `resolveUserConfigPath()` returns the injected path or `~/.drone-agent/config.json`. `createBuiltInPlugins` takes `userConfigPath` and `index.tsx` computes it from `--config-dir`.

## Alternatives considered

- **Reorder startup so the wizard runs before the engine is built.** Rejected: the largest change, and it touches every host path. The `applyLive` seam is small and reusable.
- **Write the config to disk and re-read it.** Rejected: `config.setValue` persists but does not update the live object; a full reload is heavier than an in-place merge.
- **Extend `DiscoveredModel` with an output-modality field** (so the default rule could prefer text-output models). Deferred: the field has no source in the OpenAI-compatible `/models` payload, and the three existing signals are enough.

## Consequences

- The model menu shows the DISCOVERED catalog (hundreds, filterable) instead of a stale five-entry list.
- The picked model is usable in the running session with no restart, and the status bar shows the full `<provider>/<model>` id.
- `applyLive` is the in-process config seam. A future live `/config set --live` command can reuse it.
- The config plugin now resolves the user config path from `--config-dir`.
- Files: `drone-core/src/capabilities.ts`; `drone-agent/src/plugins/config/index.ts`, `drone-agent/src/plugins/llm/index.ts`, `drone-agent/src/plugins/index.ts`, `drone-agent/src/first-run.tsx`, `drone-agent/src/tui/app.tsx`, `drone-agent/src/tui/components/ModelPicker.tsx`, `drone-agent/src/index.tsx`; plus tests, docs, and a changeset.
- Out of scope: an output-modality field on `DiscoveredModel`, `autoImport` persistence wiring, the `parseModelSelection` first-slash rule (correct; tests pin it), and a live `/config set --live` command.

## Validation

Discriminating proofs, each by revert-then-restore: (A) remove `applyLive` -> the in-process-activation test fails; (B) pass the bare id to `setModel` -> the full-id test fails; (C) map the picker to the hardcoded list -> the discovery test fails; (D) use the template key in `applyLive` -> the literal-key test fails. All four confirmed.
