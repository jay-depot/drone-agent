---
tags:
  [decision, drone-agent, config, secrets, env-file, first-run, api-key, adr]
related:
  [
    decisions/155-provider-model-config.md,
    decisions/209-stored-secrets-config-split.md,
    decisions/213-swarm-config-underlay-resolution.md,
    flows/startup.md,
  ]
---

# 327: First-run API key persistence via an env file

**Status**: Implemented (2026-12-18) · **Branch**: `rc/beta-1`

**Summary**: On a clean machine the first-run setup asked for a cloud API key, wrote the template `"apiKey": "${OPENAI_API_KEY}"` into `~/.drone-agent/config.json`, set the variable in the current process only, and wrote the literal key nowhere. The next start failed in `transformEnvVars` (`drone-core/src/config-schema.ts`) with `references unset environment variable`, and the agent stopped. This ADR adds an env file that the agent loads at startup, before it parses the config, and writes the key there.

## Context

`runFirstRunSetup` (`drone-agent/src/first-run.tsx`) had three near-identical cloud branches (OpenAI, Anthropic, OpenRouter). Each asked for a key, wrote a `${VAR}` template into the user config, set `process.env[KEY]` for the running process, and logged "Set …_API_KEY in your environment or edit the config file directly." The key was never persisted.

`transformEnvVars` interpolates every config layer at parse time and **throws** when a referenced variable is unset. So the config the wizard wrote bricked the very next launch. Nothing on the tree loaded a `.env` file or any agent-side secret store; `dotenv` was only a transitive dependency, and `DRONE_ENV_FILE` was unused.

Two postures already existed: the disk-config path throws on an unset `${VAR}`, while the swarm-underlay path drops the row with a warning. `~/.drone-agent/mcp/auth.json` (`plugins/mcp/oauth/credentials.ts`) was the one user-scope secret-file precedent (mode `0600`, tmp + rename).

## Decision

**D1 — The mechanism is an env file.** The agent loads a `KEY=VALUE` file into `process.env` at startup, before it parses any config. The config file keeps the `${VAR}` template, so it stays shareable.

**D2 — Default path `~/.drone-agent/env`; `--env-file <path>` overrides.** The default follows `--config-dir`: `<configDir ?? homedir>/.drone-agent/env`. The file name has no leading dot. There is no `DRONE_ENV_FILE` variable.

**D3 — Load order.** The loader runs in `main()` (`src/index.tsx`) after `applyWorkingDir` and the logger, and before `loadAgentConfig`. This places it ahead of the normal path and the `migrate` subcommand.

**D4 — Precedence.** A variable already in `process.env` wins; the loader never overwrites it. A missing file is a no-op. A malformed line is skipped with one warning, and the load continues — the soft posture of the swarm underlay.

**D5 — Minimal file format.** One `KEY=VALUE` per line. Blank lines and `#` comments are ignored. Matching single or double quotes are stripped. No `export`, no interpolation, no multi-line. No new dependency.

**D6 — Write posture.** The env file is written with mode `0600`, atomically (tmp file + rename), reusing a new `writeFileAtomic` helper (`src/shared/atomic-write.ts`).

**D7 — First-run writes the key.** The three cloud branches collapse into one table-driven flow. The wizard always writes the typed key to the env file (merging into the existing file and preserving other lines), leaves the `${VAR}` template in the config, writes the config atomically, and states both file paths. The wizard now obeys `--config-dir`.

**D8 — First-run must not crash on an inactive provider.** `conversation.setModel` cannot activate the new provider in the current process (the engine read its config earlier). The call is wrapped so the OpenRouter branch does not throw. The config and env files are written before the call, so the next launch works. The current-launch gap is a separate defect with its own plan.

## Alternatives considered

- **Write the literal key into `config.json`.** Rejected: the config file would no longer be shareable, and it contradicts the `${VAR}` guidance in the bootstrap content and the provider docs.
- **An agent-side secret store plus an agent-side `${secret:NAME}` resolver.** Rejected for this change: the largest surface, and `${secret:NAME}` resolves coordinator-side only today. The env file fixes the whole class of `${VAR}` breakage (providers, MCP headers, swarm underlay templates), not just the three providers.

## Consequences

- A cloud key survives a restart. The next launch authenticates with no manual export.
- The config file keeps the `${VAR}` template and stays shareable.
- An env file also feeds every other `${VAR}` reference the agent resolves (MCP headers, swarm underlay templates).
- A spawned agent inherits the loader's `process.env` on every spawn path, and each agent process also reads `~/.drone-agent/env` at its own startup.
- Files: new `drone-agent/src/runtime/env-file.ts`, `drone-agent/src/shared/atomic-write.ts`; changed `drone-agent/src/cli.ts`, `drone-agent/src/index.tsx`, `drone-agent/src/first-run.tsx`, the four bootstrap content items, `docs/agents/provider-model-config.md`, `AGENTS.md`; plus tests and a changeset. No `drone-core` change.
