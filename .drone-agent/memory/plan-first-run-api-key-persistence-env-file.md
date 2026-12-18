---
key: plan-first-run-api-key-persistence-env-file
tags:
  - plan
  - first-run
  - config
  - secrets
  - env-file
  - drone-agent
  - api-key
  - beta
created: 2026-12-18T20:32:47.535Z
updated: 2026-12-18T20:32:47.535Z
---

# Plan: persist the first-run cloud API key in an env file

Status: READY (2026-12-18). Branch rc/beta-1. Plan written by persona `plan`. NOT yet executed.

## Summary

drone-agent writes a cloud API key nowhere at first-run. `runFirstRunSetup` (drone-agent/src/first-run.tsx) prompts for the key, writes the template `"apiKey": "${OPENAI_API_KEY}"` to `~/.drone-agent/config.json`, sets the variable in the current process only (`process.env[KEY]=key`), and tells the user to export it. The next start fails in `transformEnvVars` (drone-core/src/config-schema.ts:432) with `references unset environment variable`, and the agent stops.

This plan adds an env file. The agent loads the file at start, before it parses the config. The first-run setup writes the key to the file. Default path `~/.drone-agent/env`. Flag `--env-file <path>` overrides. The config file keeps the `${VAR}` template, so it stays shareable.

This plan fixes the NEXT-LAUNCH failure only. Defect 2 (see below) is a separate plan.

## Decisions (all selections, explicit)

| Topic | Decision |
| ----- | -------- |
| Mechanism | Env file (dotenv style) loads into process.env before config parse. |
| Default path | `<configDir ?? homedir>/.drone-agent/env`. No leading dot on the file name. |
| CLI flag | `--env-file <path>` = absolute override. No `DRONE_ENV_FILE` variable. |
| Precedence | A variable already in process.env wins. The loader never overwrites it. |
| Missing file | No-op. No warning. |
| File format | One KEY=VALUE per line. `#` comment lines and blank lines ignored. Matching single/double quotes stripped. No export, no interpolation, no multi-line. |
| Bad line | Skip the line. One warning. Do not stop. |
| Write mode | Env file written 0600, atomically (tmp file + rename). |
| Config file | Keeps `${OPENAI_API_KEY}` / `${ANTHROPIC_API_KEY}` / `${OPENROUTER_API_KEY}`. |
| First-run write | Always write the typed key. Merge its variable into the env file. Keep all other lines. |
| --config-dir | First-run must obey it (today it hardcodes homedir, first-run.tsx:55-56). |
| config.json write | Make it atomic (tmp+rename). |
| Code shape | One table-driven flow replaces the three near-identical cloud branches. |
| Docs | Update 4 bootstrap items. NO manifest item added. Count stays 18. |
| Records | One patch changeset. ADR 327 + wiki stub. Update AGENTS.md + docs/agents/provider-model-config.md. |
| Out of scope | Defect 2 (current session cannot use the new provider). Own plan. |

## Steps (agent, files)

STEP 1 (code) — new `drone-agent/src/runtime/env-file.ts` + new test `drone-agent/test/env-file.test.ts`.
  Export `CONFIG_DIRECTORY_NAME` from `drone-agent/src/runtime/config.ts` if not exported; import it.
  Exports: `parseEnvFile(contents)`, `resolveEnvFilePath(configDir?, explicit?)`, `loadEnvFile(filePath, logger)`, `upsertEnvVar(filePath, key, value)`.
  parseEnvFile: split \n, strip trailing \r; skip empty/`#` lines; first `=` splits key/value; key must match /^[A-Za-z_][A-Za-z0-9_]*$/ else bad line; strip matching outer quotes on value.
  loadEnvFile: ENOENT -> {loaded:[],skipped:0}; other read error -> warn + empty; warn per bad line; set process.env[key] ONLY if currently undefined.
  resolveEnvFilePath: explicit -> path.resolve(explicit); else path.join(configDir?resolve(configDir):homedir(), CONFIG_DIRECTORY_NAME, 'env').
  upsertEnvVar: guard with withPathLock (../shared/keyed-lock.js); read (ENOENT empty); split lines, drop one trailing empty element if ends with \n; replace matching-key line or append; quote value (double) if it holds space/#/quote; join \n + trailing \n; write via writeFileAtomic mode 0o600.
  Tests: parse (plain/comment/blank/CRLF/quoted/`=`in value/no-`=` bad/bad key bad); load (sets unset, no overwrite set, missing no-op, bad-line warn, counts); path (default/configDir/explicit); upsert (create 0600, update, append, keep comments+vars, quote). Restore process.env in afterEach.

STEP 2 (code) — new `drone-agent/src/shared/atomic-write.ts` + test `drone-agent/test/atomic-write.test.ts`.
  `writeFileAtomic(filePath, contents, {mode?})`: mkdir -p dirname; write `${filePath}.${pid}.${Date.now()}.tmp` with mode; rename over target. Do NOT refactor the MCP credential writer here.

STEP 3 (code) — `drone-agent/src/cli.ts`: add `envFile?: string` to CliOptions; help line `--env-file <path>  Env file to load before config (default: <config-dir>/.drone-agent/env)`; parse branch in parseCliArgs AND parseMigrateSubcommand.

STEP 4 (code) — `drone-agent/src/index.tsx`: after applyWorkingDir + logger, BEFORE `loadAgentConfig` (~:70), add `const envFilePath = resolveEnvFilePath(invocation.options.configDir, invocation.options.envFile); await loadEnvFile(envFilePath, logger);`. Covers normal path and `migrate` (migrate.ts:90).

STEP 5 (code) — `drone-agent/src/first-run.tsx` + `drone-agent/test/first-run.test.ts`.
  Signature: `runFirstRunSetup(engine, conversation, logger, options: { configDir?: string } = {})`. Update caller at index.tsx ~:461 to pass `{ configDir: invocation.options.configDir }`.
  Paths: `const userConfigDir = path.join(options.configDir ?? os.homedir(), '.drone-agent'); const userConfigFile = path.join(userConfigDir, 'config.json'); const envFile = resolveEnvFilePath(options.configDir);`
  Add `CloudProviderSpec` table (id openai/anthropic/openrouter; label; envVar; placeholder; protocol; baseUrl; apiVersion?; models[{id,contextWindow}]; defaultModelIndex — openai 0, anthropic 1, openrouter 0). Keep current labels/URLs/placeholders/model lists.
  `buildProviderConfig(spec, selectedModel)` -> {enabledPlugins:{[id]:true}, llm:{active:`${id}/${model}`}, providers:{[id]:{protocol, apiKey:`\${ENV}` (template!), baseUrl, apiVersion?, models:{...contextWindow}}}}.
  `setupCloudProvider(...)`: ask key (freeform) -> empty warns + false; ask model (choices, defaultValue=defaultModelIndex) -> writeFileAtomic(configFile, JSON.stringify(cfg,null,2)+'\n'); upsertEnvVar(envFile, envVar, key); process.env[envVar]=key; log both files; try{conversation.setModel(selectedModel)}catch{warn "new provider not active, restart"} ; return true.
  Main loop: find spec by chosen id; call setupCloudProvider; true -> return, false -> continue.
  Ollama branch: unchanged except writeFileAtomic + resolved userConfigFile.
  Tests: mock ONLY elicitation; use a real temp dir (no fs mock). For each provider: config.json apiKey is the template; env file has ENV_VAR=key; file mode 0600; --config-dir obeyed. Restore process.env in afterEach.
  NOTE: the try/catch around setModel stops OpenRouter from crashing first-run (defect 2). Files are written before the call, so next launch works. Does NOT fix defect 2.

STEP 6 (code) — bootstrap content:
  knowledge/configuration.md "Secrets": env file at ~/.drone-agent/env, --env-file override, first-run writes the key there.
  knowledge/providers-and-models.md (~:66): key usually from the env file.
  playbooks/standalone-agent.md (~:31,:44-51): wizard writes the env file; no manual export.
  knowledge/troubleshooting.md: add "An unset environment variable at startup" entry.
  Do NOT add a manifest item (count stays 18; content-manifest.test.ts:25 untouched).

STEP 7 (code) — docs + ADR:
  docs/agents/provider-model-config.md "Secrets" section; AGENTS.md "Config System" section.
  New docs/adr/327-first-run-env-file.md (record decisions); docs/adr/index.md row.
  Wiki /home/unleet/Obsidian/drone-agent-project/flows/startup.md (env load step before config load);
  wiki decisions/327-first-run-env-file.md stub -> docs/adr/327.

STEP 8 (code) — new `.changeset/first-run-env-file.md`: `'drone-agent': patch`, body: first-run saves cloud API key to env file (~/.drone-agent/env, override --env-file), loaded at startup; before this the key was written nowhere and next launch failed. (ADR 327)

STEP 9 (code) — Final gate: run the validation criteria.

Dependencies: 1,2,3,8 independent. 4<-1,3. 5<-1,2,4. 6,7<-5. 9 last.

## Validation criteria

1. LSP passes: no errors/warnings on every touched file.
2. `pnpm -r run build` exits 0.
3. `pnpm run typecheck` and `tsc -p tsconfig.test.json` exit 0.
4. `pnpm run lint` (ESLint + Prettier) exits 0. Re-read each touched file after lint.
5. `pnpm run test` green; new tests pass (env-file, atomic-write, first-run).
6. `test/config.test.ts` (~:277-291) still asserts the hard throw. loadAgentConfig unchanged.
7. Discriminating: revert upsertEnvVar call -> first-run env assertion fails; revert loadEnvFile in index.tsx -> e2e test fails; make loadEnvFile overwrite set var -> "no overwrite" test fails.
8. E2E: write env file with OPENAI_API_KEY, loadEnvFile, then loadAgentConfig with `"apiKey":"${OPENAI_API_KEY}"` -> succeeds; without the var -> throws.
9. Search: `~/.drone-agent/env` + `--env-file` present in bootstrap + docs; old log line `Set OPENAI_API_KEY in your environment or edit the config file directly.` gone.
10. No dead code, no fluff comments. Keep JSDoc.
11. First-run output names the config file and the env file, and says the key is saved.

## Out of scope (follow-up plan)

Defect 2: after first-run the CURRENT process cannot use the new provider. Engine+config built at index.tsx:70/196/238 (same object ref). First-run runs at :461, AFTER broker activation (onPluginsLoaded :371-372). conversation.setModel reads in-memory config only: OpenRouter -> activateProvider('openai') -> getInstance undefined -> throws; OpenAI/Anthropic -> silent, targets default ollama. Only disk-reload path = config plugin rebuild() (plugins/config/index.ts:595-628); only caller = swarm onSessionStart (already fired). Needs its own plan. Both plans must land before the full wizard can be tested.

## Key facts (verified this session)

- CONFIG_DIRECTORY_NAME='.drone-agent', CONFIG_FILE_NAME='config.json' (runtime/config.ts:22-23).
- --config-dir maps to path.join(configDir, '.drone-agent', 'config.json') (config.ts:139-146).
- No env-file parser exists anywhere. dotenv only transitive. DRONE_ENV_FILE unused.
- 0600 precedent: ~/.drone-agent/mcp/auth.json (mcp/oauth/credentials.ts:38-74), tmp+rename, withKeyLock/withPathLock.
- Atomic writer precedent: config.merge (plugins/config/index.ts:511-566). deepSet: plugins/config/helpers.ts:5-41. upsertConfigFile:185-203 (NOT atomic).
- Spawned agents inherit full process.env (drone-swarm-common/spawner.ts:175-183); subagents too (plugins/subagent/plugin.ts:161-166).
- Bootstrap manifest.json = 18 items; test asserts 18 (test/plugins/bootstrap/content-manifest.test.ts:25).
- User-scope plaintext apiKey already sanctioned (runtime/provider-scope-policy.ts:59-72).
- First-run branches today: openai first-run.tsx:288-315, anthropic :362-392, openrouter :206-239.
- Revisit later: whether first-run should skip the env-file write when the variable is already exported (decision was: always write).

## Completion Summary (2026-12-18, branch rc/beta-1)

Status: COMPLETE. All 9 steps executed; all 11 validation criteria pass.

### What changed

- New `drone-agent/src/runtime/env-file.ts`: `parseEnvFile`, `resolveEnvFilePath`, `loadEnvFile`, `upsertEnvVar`. Loader sets a variable ONLY when `process.env[key]` is undefined; missing file is a no-op; a malformed line is skipped with one warning.
- New `drone-agent/src/shared/atomic-write.ts`: `writeFileAtomic(filePath, contents, {mode?})` — mkdir + tmp + rename.
- `drone-agent/src/cli.ts`: `envFile?: string` on `CliOptions`, a help line in both HELP_MAIN and HELP_MIGRATE, and a parse branch in `parseCliArgs` and `parseMigrateSubcommand`.
- `drone-agent/src/index.tsx`: `resolveEnvFilePath(...)` then `await loadEnvFile(...)` after the logger and before `loadAgentConfig` (covers the `migrate` subcommand too). The first-run call now passes `{ configDir: invocation.options.configDir }`.
- `drone-agent/src/first-run.tsx`: the three cloud branches collapse into `CLOUD_PROVIDERS` (table) + `buildProviderConfig` + `setupCloudProvider`. Writes config atomically (template preserved), writes the key to the env file (0600, atomic, merging), sets `process.env[spec.envVar]`, logs both paths, and wraps `conversation.setModel` in try/catch so an inactive provider does not crash the wizard. Ollama branch keeps its behaviour but writes atomically and uses the resolved config file path. `runFirstRunSetup` gained `options: { configDir?: string } = {}`.
- Bootstrap content (4 items): `knowledge/configuration.md` (new "The env file" section), `knowledge/providers-and-models.md`, `playbooks/standalone-agent.md` (wizard writes the env file; no manual export; credential-error note), `knowledge/troubleshooting.md` (new "An unset environment variable at startup" entry). NO manifest item added — count stays 18.
- Docs: `docs/agents/provider-model-config.md` "Secrets" section; `AGENTS.md` "Config System" section; new `docs/adr/327-first-run-env-file.md`; a row in `docs/adr/index.md`; wiki `flows/startup.md` (env-file load step + flag + related link) and wiki `decisions/327-first-run-env-file.md` stub.
- New `.changeset/first-run-env-file.md` (`drone-agent: patch`).
- Tests: new `test/env-file.test.ts` (20 — parse/path/load/upsert + an end-to-end env-file→config case), new `test/atomic-write.test.ts` (4), rewritten `test/first-run.test.ts` (7 — real temp dir, no fs mock).

### Verification results

1. LSP clean (hints only, all pre-existing).
2. `pnpm -r run build` exit 0 (18 bootstrap items copied).
3. `pnpm run typecheck` and `tsc -p tsconfig.test.json` exit 0.
4. `pnpm run lint` exit 0. NOTE: lint reformatted the whole repo — it re-dirtied two unrelated `.drone-agent` files with a prettier table-alignment + trailing-newline change; both were reverted with `git checkout --`.
5. `pnpm run test`: 419 files / 5344 tests passed, 19 skipped.
6. `test/config.test.ts` 33/33 — the hard-throw contract is unchanged (`loadAgentConfig` untouched).
7. Discriminating proofs (all bit): (A) removing `upsertEnvVar` from first-run fails 7/7 first-run tests; (B) a real built-CLI run through `index.tsx` — with the env file the `${VAR}` resolves and startup succeeds, without it the exact `references unset environment variable` error returns; (C) forcing `loadEnvFile` to overwrite fails the "does not overwrite" test (`received "from-file"`).
8. E2E test in `env-file.test.ts` covers the same positive+negative pair at the unit level.
9. Search: `~/.drone-agent/env` and `--env-file` present in the four bootstrap items and the docs; the old `Set …_API_KEY in your environment …` log line is gone (0 hits).

### Deviations / notes

- The plan said "STEP 1 (code) — export CONFIG_DIRECTORY_NAME if not exported". It was ALREADY exported (`config.ts:22`), so no change was needed there.
- Proof B was strengthened beyond the plan's sketch: instead of an in-process test, a real subprocess run of `dist/index.js` with an `echo` provider proved both halves of the startup wiring.
- Prettier (via `pnpm run lint`) reformatted the new/edited files; all were re-read before any later edit.
- Defect 2 (the current session cannot use the newly written provider) is untouched by design and needs its own plan; the try/catch added here prevents the OpenRouter branch from crashing the wizard.
