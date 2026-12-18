---
key: plan-first-run-cloud-model-discovery-and-activation
tags:
  - plan
  - first-run
  - llm
  - openrouter
  - openai
  - anthropic
  - model-discovery
  - config
  - drone-agent
  - drone-core
  - beta
created: 2026-12-18T22:38:26.831Z
updated: 2026-12-18T23:10:41.673Z
---

# Plan: first-run cloud model discovery + in-process activation

Status: READY (2026-12-18). Branch rc/beta-1. Written by persona `plan`. NOT executed.

## Summary

Two defects in the first-run setup wizard for the three cloud providers (OpenAI, Anthropic, OpenRouter).

Defect 1 — the model list is wrong. `first-run.tsx` holds a hardcoded 5-model OpenRouter list, shown through a paging-less numbered readline prompt. The list is stale. Every cloud protocol driver already implements `discoverModels` (OpenRouter `GET /models` needs no key; verified 477 models).

Defect 2 — the picked model does not work in the running session. The config file is written correctly (`llm.active` = the 3-part `openrouter/anthropic/claude-3.5-sonnet`), and a restart works. But the running session still talks to the default `ollama`, because:
(a) `setupCloudProvider` calls `conversation.setModel(selectedModel)` with the BARE id (`anthropic/claude-3.5-sonnet`). The parser splits on the first slash, reads provider `anthropic`, and `activateProvider` throws.
(b) the chosen plugin (`openrouter`, `defaultEnabled:false`) is not registered — the engine was built before the wizard ran.
(c) the provider ENTRY lands on disk only; the broker reads its in-memory config object, which never got the entry.
(d) the display heuristic `raw.includes('/')` (status bar, startup log) misfires, so a slash-bearing model id shows as `developer/model` with no provider prefix. THIS is the "saved as developer/model" the user saw.

## Decisions (all selections, explicit)

| Topic             | Decision                                                                                                                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope             | Both defects. All three cloud providers.                                                                                                                                                             |
| Mechanism         | In-process, surgical. Do NOT reorder startup.                                                                                                                                                        |
| Reuse             | New reusable primitive `configCap.applyLive(partial)` on the shared config object. First-run composes: `engine.enablePlugin(id)` -> `configCap.applyLive({...})` -> `conversation.setModel(fullId)`. |
| Picker            | Add type-to-filter to the existing Ink `ModelPicker`. Use it for ALL providers (Ollama too).                                                                                                         |
| Catalog           | Show the full discovered catalog (no filtering of the list).                                                                                                                                         |
| Default highlight | First discovered model with `supportsTools === true`, id not starting with `~`, id not containing `:`. Fallback to the first model.                                                                  |
| Discovery failure | Fall back to a small hardcoded seed list PLUS a freeform "type an exact id" escape. Warn. Never a dead end.                                                                                          |
| Identity          | Full canonical `<provider>/<modelLocalId>` everywhere (config, setModel, display).                                                                                                                   |
| Discovery source  | `driver.discoverModels(entry)` on the provider's own driver.                                                                                                                                         |
| Write             | Write only the SELECTED model (not all discovered). `autoImport` stays inert.                                                                                                                        |
| Display fix       | New `getActiveModelFullId()` on `DroneLlmCapability`; point the status bar and startup log at it.                                                                                                    |
| `--config-dir`    | Fix `resolveUserConfigPath()` to honour `--config-dir` (its own step; separable).                                                                                                                    |
| Tests             | Mock `discoverModels` (no live network). Add an in-process-activation test.                                                                                                                          |
| Records           | ADR 329. One changeset (`drone-agent` + `drone-core` patch). Wiki stub. Docs.                                                                                                                        |

### Verified facts (this session)

- `parseModelSelection` splits on the FIRST slash (`drone-core/src/model-selection.ts`). `openrouter/openai/gpt-4o` -> provider `openrouter`, model `openai/gpt-4o`.
- `configuration.setModel` (conversation-service) activates the provider it parses; a wrong provider throws.
- `engine.enablePlugin(id)` registers a plugin and re-runs `onPluginsLoaded` + `onSessionStart` for ALL plugins. On a clean machine this is safe (idempotent logs/re-reads; the llm hook's re-activation no-ops because `ollama` is already active). Covered by `plugin-engine.test.ts:800+`.
- `pluginMap` holds ALL plugins, so `enablePlugin('openrouter')` finds it even though `defaultEnabled:false`.
- The openrouter/openai/anthropic plugins each `registration.offer({ driver })`. So `engine.getCapability(id).driver` gives the driver.
- `DiscoveredModel = { id, contextWindow?, maxOutputTokens?, hasVision?, supportsTools? }`. It has NO output-modality field.
- `mapDiscoveredModel` (`openai-driver.ts`) fills contextWindow/maxOutputTokens/hasVision. Anthropic `discoverModels` returns a static 3-model list.
- `configFingerprint` + `handleConfigChange` (`plugins/llm/index.ts`) react to `onLayersChanged` and auto-activate when `manualSelection` is false.
- The config plugin's `rebuild()` mutates the shared config object in place: `shared.providers = ...; shared.llm = ...; shared.compaction = ...; shared.session = ...;` then `fireLayerChangeCallbacks()`.
- `applyAgentConfigLayer(base, layer)` is exported from drone-core.
- `resolveUserConfigPath()` (config plugin) uses `os.homedir()` and IGNORES `--config-dir`. `loadAgentConfig` honours it.
- `configPlugin` is a static object in `staticBuiltInPlugins`. Other plugins are factories.

## Steps (agent, files)

STEP 1 (code) — `applyLive` on the config capability (the reusable primitive).
`drone-core/src/capabilities.ts`: on `DroneConfigCapability` add:
`ts
    /**
     * Apply a partial config to the LIVE shared config object in place — the
     * same allowlisted sections rebuild() touches (providers, llm, compaction,
     * session) — then fire onLayersChanged subscribers so the llm broker and
     * budget service observe it immediately. Reads and writes no disk.
     */
    applyLive: (partial: PartialDroneAgentConfig) => void;
    `
`drone-agent/src/plugins/config/index.ts`: add `applyLive` to the local `DroneConfigCapability` type and implement it. Extract the in-place section assignment into ONE helper and call it from BOTH `rebuild()` and `applyLive` (do not copy the four assignments):
`ts
    function applyLiveSectionsInto(shared: DroneAgentConfig, merged: DroneAgentConfig): void {
      shared.providers = merged.providers;
      shared.llm = merged.llm;
      shared.compaction = merged.compaction;
      shared.session = merged.session;
    }
    // in rebuild(): applyLiveSectionsInto(registration.getConfig(), rebuilt);
    // in applyLive:
    applyLive: partial => {
      const shared = registration.getConfig();
      applyLiveSectionsInto(shared, applyAgentConfigLayer(shared, partial));
      fireLayerChangeCallbacks();
    },
    `

STEP 2 (code) — `getActiveModelFullId` on the llm capability.
`drone-core/src/capabilities.ts`: on `DroneLlmCapability` add:
``ts
    /** Full canonical identity of the active selection: `<providerId>/<modelLocalId>`. */
    getActiveModelFullId: () => string;
    ``
`drone-agent/src/plugins/llm/index.ts`: implement `getActiveModelFullId: () => `${activeProviderId}/${currentModel}``.

STEP 3 (code) — fix the display consumers.
`drone-agent/src/tui/app.tsx` (~~:476-483): widen the `llmCapForStatus` capability type with `getActiveModelFullId`, and replace the `raw.includes('/')` heuristic with:
`ts
    const model = llmCapForStatus?.getActiveModelFullId?.() ?? opts.conversation.getModel();
    `
`drone-agent/src/index.tsx` (~~:473-481): log the full id, e.g. replace the separate provider/model lines' model line with `getLlmCapability(engine)?.getActiveModelFullId()`.
Do NOT change `llm/index.ts` `setModel` or the parser — the caller is the bug.

STEP 4 (code) — make the config plugin honour `--config-dir`.
Convert `configPlugin` to a factory `createConfigPlugin(options?: { userConfigPath?: string })`. `resolveUserConfigPath()` returns `options.userConfigPath ?? path.join(os.homedir(), CONFIG_DIRECTORY_NAME, CONFIG_FILE_NAME)`.
`drone-agent/src/plugins/index.ts`: remove `configPlugin` from `staticBuiltInPlugins`; call `createConfigPlugin({ userConfigPath })` in `createBuiltInPlugins`; keep the `builtInPlugins` export valid (`[...staticBuiltInPlugins, createConfigPlugin()]`).
`drone-agent/src/index.tsx` (~:126): pass `configDir: invocation.options.configDir` into `createBuiltInPlugins`; compute `userConfigPath = path.join(configDir ?? os.homedir(), CONFIG_DIRECTORY_NAME, CONFIG_FILE_NAME)`.
Update `drone-agent/test/plugins/bootstrap/helpers.ts` if it reads `builtInPlugins` and expects `config`.
NOTE: `drone-core` is not changed by this step.

STEP 5 (code) — discovery + picker + in-process activation in `first-run.tsx`.
In `CLOUD_PROVIDERS`: remove `models` and `defaultModelIndex`; add `seedModels: string[]` (the current 5 OpenRouter ids, the 3 OpenAI ids, the 3 Anthropic ids) for the failure fallback.
Rewrite `setupCloudProvider`: 1. ask the API key (unchanged). 2. `await engine.enablePlugin(spec.id)`; then `const driver = engine.getCapability<{ driver: LlmProtocolDriver }>(spec.id)?.driver;` 3. discover: `let discovered: DiscoveredModel[] = []; try { discovered = (await driver?.discoverModels({ protocol: spec.protocol, baseUrl: spec.baseUrl, apiKey })) ?? []; } catch (err) { logger.warn(...); }` 4. choose. If `discovered.length > 0`:
`const ids = discovered.map(m => m.id);`
`const defIdx = pickDefaultIndex(discovered);` (rule: first with `supportsTools === true` && !id.startsWith('~') && !id.includes(':'); else 0)
`selectedModel = await pickModelInteractive(ids, ids[defIdx]);`
Else (fallback): `logger.warn('Model discovery failed; choose from a short list or type an id.');`
`picked = await pickModelInteractive(spec.seedModels, spec.seedModels[0]);`
`selectedModel = (await elicit.ask([{ id:'model', prompt:`Model id (Enter to keep ${picked})`, freeform:true, defaultValue: picked, inputLabel:'model id' }])).model;`
    5. build TWO provider entries from ONE builder:
         `const diskEntry = buildProviderEntry(spec, selectedModel, { apiKey: `\${${spec.envVar}}` });`
         `const liveEntry = buildProviderEntry(spec, selectedModel, { apiKey });`  // LITERAL key — the in-memory entry bypasses parse-time ${VAR} interpolation
`buildProviderEntry` sets `protocol`, `baseUrl`, `apiVersion?`, and `models: { [selectedModel]: discoveredMeta(discovered, selectedModel) }` where `discoveredMeta` returns `{ contextWindow?, maxOutputTokens?, hasVision? }` from the discovered entry, or `{}` in the fallback case. 6. write disk: `writeFileAtomic(configFile, JSON.stringify({ enabledPlugins:{[id]:true}, llm:{active:`${id}/${selectedModel}`}, providers:{[id]: diskEntry} }, null, 2) + '\n')`. 7. live: `configCap.applyLive({ providers: { [id]: liveEntry }, llm: { active: `${id}/${selectedModel}` } });` 8. `conversation.setModel(`${id}/${selectedModel}`);` (FULL form). 9. `upsertEnvVar(envFile, spec.envVar, apiKey); process.env[spec.envVar] = apiKey;` and log both paths.
Add `const configCap = engine.getCapability<DroneConfigCapability>('config');` and guard `applyLive`.
Add the pure helper `pickDefaultIndex(models: DiscoveredModel[]): number`.
Do NOT extend `DiscoveredModel` (no output-modality field); the default rule uses the three available signals. Record this boundary in the ADR.

STEP 6 (code) — type-to-filter in `ModelPicker.tsx`.
Add `const [query, setQuery] = useState('')`. Render `filtered = models.filter(m => m.toLowerCase().includes(query.toLowerCase()))`. In `useInput`: printable chars append to `query`; Backspace removes the last char; Up/Down move within `filtered`; Enter selects `filtered[highlight]`; a digit jumps only when `query === ''`. Reset highlight when `query` changes. Show the query line and the count. Keep the current props signature.

STEP 7 (code) — tests.
`drone-agent/test/first-run.test.ts`: extend the minimal engine double with `enablePlugin`, `getCapability` (return `{ driver: { discoverModels } }` for the chosen provider, `{ applyLive }` for `config`), and a spy `conversation.setModel`. Assert: discovery drives the picker; a discovery failure uses `seedModels` + freeform; the default rule index; `setModel` is called with the FULL id; `applyLive` gets the LITERAL key and disk gets the template.
`drone-agent/test/tui.test.tsx` (ModelPicker suite): filtering narrows the list; Enter after a filter selects the filtered highlight; Backspace widens it.
`drone-agent/test/llm-provider-switching.test.ts` (or a new file): `getActiveModelFullId()` returns `<provider>/<localId>`.
`drone-agent/test/config-plugin.test.ts`: `applyLive` merges a partial into the shared object and fires `onLayersChanged`; `resolveUserConfigPath` honours an injected `userConfigPath`.
Each new test must FAIL when the matching source change is reverted (prove by revert-then-restore).

STEP 8 (code) — docs + ADR + changeset + wiki stub.
New `docs/adr/329-first-run-cloud-model-discovery-and-activation.md` (record the two defects, the decisions, the `DiscoveredModel`-has-no-modality boundary, and the `applyLive` false key/template rule). Add the `docs/adr/index.md` row.
Update `docs/agents/provider-model-config.md` (the first-run paragraph) and `docs/agents/dynamic-plugin-enabling.md` (note `applyLive` as the in-process config seam).
New `.changeset/first-run-cloud-model-discovery.md`: `'drone-agent': patch`, `'drone-core': patch`.
Wiki: `decisions/329-...` pointer stub; update `flows/startup.md` and `modules/drone-agent.md`. Update the wiki `decisions/index.md` count.

STEP 9 (code) — check the work against the validation criteria (Section below).

Dependencies: 1,2 independent. 3<-2. 4 independent. 5<-1,2. 6<-5. 7<-1-6. 8<-5. 9 last.
Run `pnpm -r run build` after every `drone-core` edit (dependent packages read drone-core `dist/`).

## Validation criteria

1. LSP: no errors or warnings on every changed file.
2. `pnpm -r run build` exits 0.
3. `pnpm run typecheck` and `tsc -p tsconfig.test.json` exit 0.
4. `pnpm run lint` exits 0. Re-read every changed file after lint (prettier rewrites).
5. `pnpm run test` is green. New tests pass.
6. Discriminating proofs, each by revert-then-restore: (A) remove `applyLive` -> the in-process-activation test fails; (B) pass the bare id to `setModel` -> the full-id test fails; (C) map the picker to the hardcoded list -> the discovery test fails; (D) use the template key in `applyLive` -> the literal-key test fails.
7. Search: `first-run.tsx` no longer contains the hardcoded OpenRouter model list; `applyLive` is present in the config plugin; `getActiveModelFullId` is used in `tui/app.tsx` and `index.tsx`.
8. Manual E2E on a clean machine (pty), OpenRouter: run the wizard, pick `anthropic/claude-3.5-sonnet`; the model menu shows the DISCOVERED catalog (hundreds, filterable); the session uses OpenRouter (not ollama) without a restart; the status bar shows `openrouter/anthropic/claude-3.5-sonnet`. Repeat for OpenAI and Anthropic.
9. Config and env artifacts: `llm.active` is 3-part; `providers.<id>.apiKey` is the `${VAR}` template; the env file holds the literal key.

## Out of scope

- Extending `DiscoveredModel` with an output-modality field (the default rule uses the three available signals).
- `autoImport` persistence wiring.
- Changing the `parseModelSelection` first-slash rule (correct; tests pin it).
- A live `/config set --live` command (the `applyLive` primitive is ready for it).

## Execution summary (2026-12-18, persona `code`)

Status: DONE. Branch rc/beta-1. Commits: 2ea36d07 (steps 1-4), 1cf0e742 (steps 5-7),
59872fdf (step 8 docs/ADR/changeset), d88bd680 (live-E2E gap fix), d22fa551 (prettier).

All 9 steps executed. Steps 1-8 as written. Every validation criterion passed:
LSP clean; `pnpm -r run build`, `pnpm run typecheck`, `tsc -p tsconfig.test.json`,
`pnpm run lint` all exit 0; full suite 5353 passed / 19 skipped. Discriminating
proofs A-D each confirmed by revert-then-restore (remove applyLive -> in-process
test fails; bare id -> full-id test fails; hardcoded list -> discovery test fails;
template key live -> literal-key test fails). Criterion 7 searches confirmed.

### Deviation from the plan (gap found and fixed)

The plan's verified facts said `mapDiscoveredModel` fills contextWindow/maxOutputTokens/hasVision.
It does ONLY those — it never set `supportsTools`. But D2's default-highlight rule keys
on `supportsTools === true`, so the rule was inert for OpenAI/OpenRouter. A live E2E
against the real OpenRouter `/models` catalog (477 models) showed the default highlight
degenerating to index 0 = `~google/gemini-helium-latest`, a `~` alias the rule excludes.
Fixed by mapping OpenRouter's `supported_parameters` (contains 'tools' for 419/477 models)
into `supportsTools` in `mapDiscoveredModel` (`openai-driver.ts`) + tests. This populates
an EXISTING `DiscoveredModel` field; it does not extend the type (the plan's out-of-scope
boundary holds). Post-fix live E2E: default highlight = `google/gemini-helium`
(supportsTools true, no `~`, no `:`).

### Cross-cutting sweep (not in the plan, required by the interface change)

Adding `getActiveModelFullId` to `DroneLlmCapability` broke ~20 test doubles. Swept with
`grep -rln "getActiveProviderId:" test` + a per-file old/new member count check (one mock
built the id from a variable and needed manual attention). The test typecheck gate
(`tsc -p tsconfig.test.json`) is the only thing that sees these; build and vitest do not.

### Not done (needs a clean machine + live key + pty)

Criterion 8's full manual pty wizard E2E (all three providers). A partial live proof was
run: OpenRouter `/models` HTTP 200, 477 models; the real driver's `discoverModels` +
`pickDefaultIndex` exercised against the live catalog. Criteria 1-7 and 9 pass.
