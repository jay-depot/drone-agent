---
key: plan-ws7-https-defaults-and-premount
tags:
  - plan
  - beta
  - networking
  - https
  - tools
  - personas
  - premount
  - drone-agent
  - rc-beta-1
created: 2026-12-08T22:38:56.550Z
updated: 2026-12-08T23:05:39.972Z
---

# Plan: Workstream 7 — HTTPS defaults and the subagent return pre-mount

## Summary

This plan does two things.

1. It makes a default install connect. Today the coordinator serves HTTPS on port
   3456, and the beacon dials HTTP on port 3458. A new user gets no connection.
   The beacon also logs "Running in offline mode". The plan makes the beacon
   default to HTTPS on port 3456, adds one shared constant that holds both
   defaults, and removes a config key that no code reads.

2. It pre-mounts the `subagent__return` tool. Today every tool starts unmounted.
   A subagent cannot call `subagent__return` unless the model first discovers
   and mounts it. The plan adds a `defaultMounted` tool flag, and the engine
   mounts such tools at start.

The plan is ready for execution. A worker can start at Step 1 and stop at the
last step. This plan does not implement the work.

## Why

The first beta release has one goal: a new user can install the software and use
it. Workstream 7 of the roadmap holds two items:

- **Item 3.8** — the HTTPS default mismatch. This item is also Workstream 5,
  items 1 and 2. It blocks a default install.
- **Item 5.8** — the pre-mount check-in. The mechanism exists. No default policy
  exists.

The audit pages `drone-agent-beta-networking-blockers-2026-12-08` and
`roadmap-3-8-https-default-mismatch-full-trace` hold the measurements. The plan
below repeats every fact that an agent needs, so the plan is complete on its own.

The user also decided to fold in **Workstream 5, item 3** (the beacon default
coordinator port), because items 1 and 3 are one bug with two parts. The user
decided to keep the plan small and to move the remaining Workstream 5 items to a
follow-up plan.

## Scope

### In scope

- Workstream 7, item 3.8 (HTTPS defaults): Workstream 5 items 1, 2, and 3.
- Workstream 7, item 5.8 (pre-mount): only `subagent__return`.

### Out of scope

- Workstream 5, items 4, 5, 7, 8, and 10. A follow-up plan covers them.
- Workstream 5, item 6. The audit confirmed it as designed. Do not change it.
- Workstream 5, item 9. Already done (ADR 175).
- A general "derive the scheme" helper. Do not build one.
- Any change to the coordinator's HTTPS default (it stays on).
- Any change to the coordinator's mTLS design.

## Measured facts (branch `rc/beta-1`, HEAD `f98c8e93`)

Read this section before you change a file. Every line number below is correct
at `f98c8e93`.

### The HTTPS mismatch

| Item | Location | Value |
| --- | --- | --- |
| Coordinator serve scheme | `drone-coordinator/src/index.ts:126` | `useHttps: true` |
| Coordinator port | `drone-coordinator/src/index.ts:78` | `DEFAULT_PORT = 3456` |
| Beacon outbound scheme | `drone-beacon/src/index.ts:152` | `process.env.COORDINATOR_HTTPS === 'true'` (false when unset) |
| Beacon outbound port | `drone-beacon/src/index.ts:259-261` | `config.coordinatorPort = DEFAULT_PORT + 1` (= 3458) |
| Beacon own port | `drone-beacon/src/index.ts:90` | `DEFAULT_PORT = 3457` |

The beacon port bug: the code adds 1 to the **beacon's own** port. The correct
base is the **coordinator's** port.

The coordinator has no environment variable for its scheme. The beacon has no
`--no-coordinator-https` flag, so a user cannot choose plain HTTP.

`useHttps` in the config file is dead. It is declared at
`drone-swarm-common/src/config-file.ts:113`, allowlisted at `:129`, and
validated at `:393-395`. No code reads it.

The coordinator's `--no-https` **disables mTLS**. The middleware at
`drone-coordinator/src/mtls.ts:~119` logs "Primary coordinator port is running
without HTTPS — mTLS is disabled and the API is unauthenticated", and it lets
every `/api` request through. Do not make the coordinator default to HTTP.

### The pre-mount gap

- `ToolRegistry.add` sets `mounted: false`. Only mounted tools reach the model:
  `conversation-service.getLlmTools()` calls `engine.listTools()`, which calls
  `toolRegistry.listMounted()`.
- The engine mounts only the three runtime meta-tools, in
  `registerRuntimeMetaTools()` (`drone-agent/src/runtime/plugin-engine.ts:1028`).
  The call site is `plugin-engine.ts:1322`, after the plugin loop at `:1317`.
- The subagent plugin registers the `return` tool in subagent mode
  (`drone-agent/src/plugins/subagent/plugin.ts:48-78`). **No code mounts it.**
- Therefore a subagent relies on the implicit-return safety net in
  `drone-agent/src/interactive.ts:143-147` and `:186`.
- The tool flags on `DroneToolDefinition` are `defaultHidden`,
  `alwaysVisible`, and `preventUnmount`
  (`drone-core/src/plugin-system.ts:33, 39, 45`). There is no `defaultMounted`
  flag.
- The persona sweep `applyToolPremount()`
  (`drone-agent/src/plugins/persona/index.ts:98-102`) unmounts every mounted
  tool whose name does not start with `runtime__`. A mounted `subagent__return`
  is swept when a persona is active.
- `unmountTracked` refuses a tool with `preventUnmount`, and it logs
  `refusing to unmount <name>: engine-owned tool`
  (`drone-agent/src/runtime/plugin-engine.ts:592-596`).
- The persona filter `getFilteredTools()`
  (`drone-agent/src/plugins/persona/index.ts:127-155`) keeps a tool only if it
  is premounted, or `alwaysVisible`, or matches `allowedTools`.

### The propagation trap (ADR 262)

`DroneToolDescriptor` is a separate type from `DroneToolDefinition`. The filter
reads the descriptor. A construction site that does not copy a new field
compiles with no error and drops the flag. There are **four** sites:

1. `drone-core/src/tool-registry.ts:42` (`listAll`)
2. `drone-core/src/tool-registry.ts:105` (`listMounted`)
3. `drone-core/src/tool-registry.ts:148` (`listUnmountedWithSchemas`)
4. `drone-agent/src/plugins/mcp/index.ts:684` (`collectServerSummaries`)

## Decisions (locked)

Do not change these during execution.

| Number | Decision |
| --- | --- |
| D1 | Add one shared constant module in `drone-swarm-common`. It holds `DEFAULT_COORDINATOR_PORT` (3456) and `DEFAULT_COORDINATOR_USE_HTTPS` (true). Both servers read it. |
| D2 | The beacon's outbound HTTPS default becomes **true**. Add a `--no-coordinator-https` flag. |
| D3 | The beacon's default coordinator port becomes **3456** (the shared constant). |
| D4 | Keep the coordinator's HTTPS default **on**. Do not add an environment variable for it. |
| D5 | **Delete** the `useHttps` config-file key: the type field, the allowlist entry, and the validator block. |
| D6 | The beacon does **not** get a default `coordinatorHost`. A beacon with no coordinator is a valid setup. |
| D7 | Add a `defaultMounted?: boolean` field to `DroneToolDefinition` and to `DroneToolDescriptor`. |
| D8 | Add `preventUnmount?: boolean` to `DroneToolDescriptor` (it is already on the definition). |
| D9 | At engine start, mount every tool whose definition has `defaultMounted: true`. Use `mountTracked` so the disclosure bookkeeping stays correct. |
| D10 | A `defaultMounted` tool is always visible. Add it to the `alwaysVisible` clause in `getFilteredTools`. Keep the clause order: premount, then alwaysVisible/defaultMounted, then defaultHidden/inclusion. |
| D11 | The persona sweep must not attempt to unmount a protected tool. Change the guard to skip `preventUnmount` tools. |
| D12 | The `subagent__return` tool gets `defaultMounted: true` and `preventUnmount: true`. Do not pre-mount any other tool. |
| D13 | A `defaultMounted` tool must not also set `defaultHidden: true`. State this rule in the type comment. |
| D14 | Scheme precedence for the coordinator link: default, then environment, then CLI flag. The CLI flag wins. There is no config-file layer for the link. |
| D15 | Write two ADRs: 301 (the `defaultMounted` tool fixture) and 302 (the HTTPS default unification). |

## Prerequisites

- **P1.** Run `git status`. The branch must be `rc/beta-1`, and the tree must be
  clean.
- **P2.** Run `pnpm -r run build` from the root. It must pass. Dependent
  packages read the built output of `drone-core` and `drone-swarm-common`.
- **P3.** Read the two seeds: `plan-seed-networking-edge-cases` and
  `plan-seed-premount-checkin`.
- **P4.** Confirm the ADR frontier. The highest ADR is `300`. The next free
  numbers are `301` and `302`.

## Phase 1 — One shared default, and a connecting default install

**Step 1 — Add the shared constant module.** (Agent: coder)

Create the file `drone-swarm-common/src/coordinator-defaults.ts`:

```ts
/**
 * Defaults for the coordinator's primary (beacon-facing) port. Both the
 * coordinator (server) and the beacon (client) read these, so the two
 * defaults cannot drift apart.
 */

/** The coordinator's primary port. */
export const DEFAULT_COORDINATOR_PORT = 3456;

/** True when the coordinator's primary port uses HTTPS. */
export const DEFAULT_COORDINATOR_USE_HTTPS = true;
```

Add the export to `drone-swarm-common/src/index.ts`:

```ts
export * from './coordinator-defaults.js';
```

**Step 2 — Point the coordinator at the shared constant.** (Agent: coder)

In `drone-coordinator/src/index.ts`:
1. Import `DEFAULT_COORDINATOR_PORT` and `DEFAULT_COORDINATOR_USE_HTTPS` from
   `drone-swarm-common`.
2. Change line 78 to `const DEFAULT_PORT = DEFAULT_COORDINATOR_PORT;`.
3. Change line 126 to `useHttps: DEFAULT_COORDINATOR_USE_HTTPS,`.

Do not add an environment variable for the coordinator scheme. Keep the
`--https` and `--no-https` flags.

**Step 3 — Change the beacon defaults and flags.** (Agent: coder)

In `drone-beacon/src/index.ts`:
1. Import `DEFAULT_COORDINATOR_PORT` and `DEFAULT_COORDINATOR_USE_HTTPS`.
2. Add a small local helper near the other helpers:

```ts
function readBoolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  console.warn(`Ignoring ${name}="${raw}" (expected true or false).`);
  return fallback;
}
```

3. Change line 152 to:

```ts
coordinatorUseHttps: readBoolEnv('COORDINATOR_HTTPS', DEFAULT_COORDINATOR_USE_HTTPS),
```

4. Add a flag branch next to `--coordinator-https` (near line 184):

```ts
} else if (arg === '--no-coordinator-https') {
  config.coordinatorUseHttps = false;
```

5. Change the port default at lines 259-261:

```ts
if (config.coordinatorHost && !config.coordinatorPort) {
  config.coordinatorPort = DEFAULT_COORDINATOR_PORT;
}
```

Note on precedence: the CLI flag sets `config.coordinatorUseHttps` during the
scan. The config-file merge runs after the scan, and it does not read this key.
Therefore the flag already wins. Confirm this with a test (Step 5).

**Step 4 — Correct the help text.** (Agent: coder)

In `drone-beacon/src/index.ts`, in the help string near line 214:
1. Change `--coordinator-port <n> ... (default: ${DEFAULT_PORT + 1})` to use
   `${DEFAULT_COORDINATOR_PORT}`.
2. Change the `--coordinator-https` line to state that it is the default, and
   add a `--no-coordinator-https` line:

```
  --coordinator-https          Use HTTPS for the coordinator connection (default)
  --no-coordinator-https       Use plain HTTP for the coordinator connection
```

In `drone-coordinator/src/index.ts`, remove the stale sentence from the
`--https` help line. The sentence "COORDINATOR_HTTPS env is not read" is still
true. Keep it, or shorten it to "HTTPS is on unless you pass --no-https".

**Step 5 — Test the beacon defaults and the precedence.** (Agent: tester)

Add tests to `drone-beacon/test/`. Assert each item:
1. With no environment variable and no flag, `coordinatorUseHttps` is `true`.
2. `COORDINATOR_HTTPS=false` gives `false`.
3. `--no-coordinator-https` gives `false`, and it wins over
   `COORDINATOR_HTTPS=true`.
4. With `--coordinator-host` set and no port, `coordinatorPort` is `3456`.

## Phase 2 — Remove the dead config key

**Step 6 — Delete `useHttps` from the config-file schema.** (Agent: coder)

In `drone-swarm-common/src/config-file.ts`:
1. Delete the `useHttps?: boolean;` line from `ServerConfigFile` (line 113).
2. Delete the `'useHttps',` line from `ALLOWED_KEYS` (line 129).
3. Delete the validator block (lines 393-395):

```ts
if (value.useHttps !== undefined && typeof value.useHttps !== 'boolean') {
  errors.push('"useHttps" must be a boolean');
}
```

**Step 7 — Flip the config-file tests.** (Agent: tester)

In `drone-swarm-common/test/config-file.test.ts`, the cases at lines 19 and 61
accept `useHttps` as a value. Change them:
- A config file that contains `useHttps` must now be **rejected** with the
  message `unknown key "useHttps"`.

## Phase 3 — The `defaultMounted` tool fixture

**Step 8 — Add the two descriptor fields.** (Agent: coder)

In `drone-core/src/plugin-system.ts`, add this field to `DroneToolDefinition`
after `preventUnmount` (line 45):

```ts
/**
 * If true, the engine mounts this tool at start, and the tool is always
 * visible to the model. A default-mounted tool is a fixture that the model
 * always needs. Do not combine this field with `defaultHidden`.
 */
defaultMounted?: boolean;
```

In `drone-core/src/session-types.ts`, add these fields to `DroneToolDescriptor`
(near line 111):

```ts
/**
 * Exempt from persona `allowedTools` inclusion patterns AND mounted at start.
 * Propagated from `DroneToolDefinition.defaultMounted`.
 */
defaultMounted?: boolean;
/**
 * The engine refuses to unmount this tool. Propagated from
 * `DroneToolDefinition.preventUnmount`.
 */
preventUnmount?: boolean;
```

**Step 9 — Propagate the fields at every construction site.** (Agent: coder)

The type system does not catch a missed copy. Update all four sites:

1. `drone-core/src/tool-registry.ts:42-43` (`listAll`):
```ts
defaultHidden: entry.definition.defaultHidden,
alwaysVisible: entry.definition.alwaysVisible,
defaultMounted: entry.definition.defaultMounted,
preventUnmount: entry.definition.preventUnmount,
```
2. `drone-core/src/tool-registry.ts:105-106` (`listMounted`): the same four
   lines.
3. `drone-core/src/tool-registry.ts:148-149` (`listUnmountedWithSchemas`): the
   same four lines.
4. `drone-agent/src/plugins/mcp/index.ts:684-685` (`collectServerSummaries`):
```ts
defaultHidden: false,
alwaysVisible: entry.definition.alwaysVisible,
defaultMounted: entry.definition.defaultMounted,
```

**Step 10 — Mount the default-mounted tools at start.** (Agent: coder)

In `drone-agent/src/runtime/plugin-engine.ts`, add a function next to
`registerRuntimeMetaTools`:

```ts
/**
 * Mount every tool whose definition sets `defaultMounted`. These are fixtures
 * the model always needs (for example `subagent__return`).
 */
function mountDefaultMountedTools(): void {
  for (const tool of toolRegistry.listAll()) {
    if (!tool.defaultMounted) continue;
    if (toolRegistry.isMounted(tool.name)) continue;
    mountTracked(tool.name);
  }
}
```

Call it in `initialize()` directly after `registerRuntimeMetaTools()`
(line 1322):

```ts
registerRuntimeMetaTools();
mountDefaultMountedTools();
```

Use `mountTracked`, not `toolRegistry.mount`, so the `everMountedTools` set
stays correct for the availability disclosure.

**Step 11 — Keep a default-mounted tool visible.** (Agent: coder)

In `drone-agent/src/plugins/persona/index.ts`, change the filter at line 149:

```ts
if (t.alwaysVisible || t.defaultMounted) {
  return notExcluded?.has(t.name) ?? true;
}
```

Do not move this clause. The premount check on line 148 stays first (ADR 262
locks that order).

**Step 12 — Stop the persona sweep at a protected tool.** (Agent: coder)

In `drone-agent/src/plugins/persona/index.ts`, change the unmount loop at lines
100-102:

```ts
for (const tool of registration.listMountedTools()) {
  if (tool.name.startsWith('runtime__')) continue;
  if (tool.preventUnmount) continue;
  registration.unmountTool(tool.name);
}
```

This removes the routine `refusing to unmount ... engine-owned tool` warning
that would otherwise appear on every persona activation.

**Step 13 — Mark the return tool.** (Agent: coder)

In `drone-agent/src/plugins/subagent/plugin.ts`, in the subagent-mode
`registerTool` call for the `return` tool (near line 48), add two fields:

```ts
ctx.registerTool({
  name: 'return',
  description: 'Return the result to the parent agent',
  defaultMounted: true,
  preventUnmount: true,
  inputSchema: {
    // unchanged
```

**Step 14 — Test the pre-mount behaviour.** (Agent: tester)

Add tests. Assert each item:

1. Engine start mounts a tool with `defaultMounted: true`, and
   `runtime__list_tools` reports it as mounted.
2. A tool with `defaultMounted: true` stays in the visible list when the active
   persona has an `allowedTools` list that does not match it.
3. The persona sweep does not unmount the tool, and it logs no refusal warning.
4. The subagent's `return` tool is in the model tool list at subagent start,
   without a `runtime__mount_tool` call.
5. A descriptor built by `listAll`, `listMounted`, and `listUnmountedWithSchemas`
   carries `defaultMounted` and `preventUnmount`.

## Phase 4 — Documentation and records

**Step 15 — Correct the bootstrap content.** (Agent: coder)

The troubleshooting page lists the three bugs this plan fixes. Remove them.

1. `drone-agent/src/plugins/bootstrap/content/knowledge/troubleshooting.md`:
   delete items 1, 2, and 3 (lines 62-75). Renumber the remaining items.
2. `drone-agent/src/plugins/bootstrap/content/knowledge/configuration.md:73`:
   remove `useHttps` from the list of accepted keys.
3. `drone-agent/src/plugins/bootstrap/content/playbooks/beacon.md`:
   - In "Steps", item 4: state that the beacon now uses HTTPS and port 3456 by
     default, so no extra flags are needed to reach a default coordinator. Keep
     the fingerprint confirmation step.
   - In "Common problems": delete the "cannot reach the coordinator" entry and
     the "wrong coordinator port" entry.
4. `drone-agent/src/plugins/bootstrap/content/playbooks/coordinator.md:27` and
   `:59-60`: correct the same two claims.
5. `drone-agent/src/plugins/bootstrap/content/playbooks/multi-agent-swarm.md:23`:
   remove the `--no-https` instruction.

**Step 16 — Write the two ADRs.** (Agent: coder)

Create `docs/adr/301-default-mounted-tool-fixture.md` and
`docs/adr/302-https-default-unification.md`. Use the format of ADR 300. Each
file needs a frontmatter block, a Context section, a Decision section, a
Consequences section, and a Related section.

Add a row for each ADR above 300 in `docs/adr/index.md`. The index rows are
exactly 3773 characters wide. Generate each row to that width; do not type it by
hand.

**Step 17 — Check the bootstrap content.** (Agent: tester)

Run `pnpm --filter drone-agent test`. Confirm:
1. The manifest test passes with 18 items (this plan adds no item).
2. The playbook tool gate passes.
3. No content file mentions `useHttps`, port 3458, or the three removed bugs.

## Phase 5 — Records and the final check

**Step 18 — Update the roadmap and the seeds.** (Agent: coder)

1. In the `roadmap` memory, mark Workstream 7 item 5.8 as resolved and item 3.8
   as resolved. Add a dated note with the new defaults.
2. In `plan-seed-premount-checkin`, record that the policy is now
   `defaultMounted` for `subagent__return` only. Keep the seed while the beta
   milestone is open.
3. In `plan-seed-networking-edge-cases`, mark items 1, 2, and 3 as done. State
   that items 4, 5, 7, 8, and 10 remain for a follow-up plan, and that item 6 is
   confirmed as designed.

**Step 19 — Check the work against the validation criteria.** (Agent: reviewer)

This is the final step. Do the following:

1. Read the "Validation criteria" section below.
2. For each criterion, find the evidence. Use the commands in the criterion.
3. Write a short report. For each criterion, state PASS or FAIL and give the
   evidence.
4. If a criterion fails, report the failure. Do not mark the plan complete.

## Risks

- **The descriptor copy sites.** A missed copy compiles with no error and drops
  the flag. Step 9 lists all four sites. Criterion 10 covers this.
- **The default change breaks an existing test.** Some tests set
  `useHttps: false` on purpose. A test that relies on the old beacon default of
  HTTP will fail. Find it and correct it in Step 5.
- **The mTLS coupling.** The coordinator's HTTPS carries the mTLS identity. Do
  not change the coordinator default. Criterion 8 covers this.
- **The persona sweep guard.** The `runtime__` prefix check is a locked
  boundary (ADR 262). Step 12 keeps it and adds one condition.

## Follow-up plan (write later)

Workstream 5 items 4, 5, 7, 8, and 10 stay open. A separate plan covers them:

- Item 4 — spawning when the beacon uses HTTPS (scheme pass-through).
- Item 5 — TLS trust on the agent-to-beacon path.
- Item 7 — a timeout on the beacon-to-coordinator HTTP client.
- Item 8 — a certificate pin on the reverse-channel WebSocket.
- Item 10 — the beacon identity on first run.

Item 6 stays closed (confirmed as designed). Item 9 is done (ADR 175).

## Validation criteria

All criteria must pass before the plan is complete.

1. **The language server reports no errors.** Run the language-server check on
   the workspace. The result must be empty.
2. **The lint command passes.** Run `pnpm run lint`. It must exit with code 0
   and no errors.
3. **The build passes.** Run `pnpm -r run build`. It must exit with code 0 and
   no errors.
4. **The test suite passes.** Run `pnpm run test`. All tests must pass.
5. **The test type-check passes.** Run `tsc -p tsconfig.test.json`. It must exit
   with code 0. (A build and a test run do not type-check test files. See ADR
   299.)
6. **The shared constant has one home.** `DEFAULT_COORDINATOR_PORT` and
   `DEFAULT_COORDINATOR_USE_HTTPS` are defined only in
   `drone-swarm-common/src/coordinator-defaults.ts`. Both servers import them.
7. **A default install connects.** Start a coordinator with no flags and a
   beacon with `--coordinator-host <host>` and no other flags. The beacon
   registers. It does not log "Running in offline mode". The beacon uses HTTPS
   and port 3456.
8. **The coordinator keeps HTTPS and mTLS.** The coordinator default scheme is
   still HTTPS, and the mTLS middleware is still enabled on the primary port.
9. **The dead key is gone.** `useHttps` appears in no `ServerConfigFile` type, no
   `ALLOWED_KEYS` entry, and no validator branch. A config file that contains
   `useHttps` is rejected with `unknown key "useHttps"`.
10. **The new fields propagate.** `defaultMounted` appears on descriptors from
    `listAll`, `listMounted`, and `listUnmountedWithSchemas`, and on the MCP
    server-summary descriptors. `preventUnmount` appears on the three registry
    descriptors.
11. **The return tool is mounted at start.** In subagent mode, the model tool
    list contains `subagent__return` with no `runtime__mount_tool` call.
12. **A default-mounted tool survives a persona.** Under a persona with an
    `allowedTools` list that does not match `subagent__return`, the tool stays
    visible, the persona sweep does not unmount it, and no refusal warning is
    logged.
13. **The bootstrap content is valid.** The manifest holds 18 items, every
    item's file exists, and the playbook tool gate passes. No content file
    mentions the three removed bugs, `useHttps`, or port 3458.
14. **The ADRs exist and the index is correct.** Files `301` and `302` exist,
    and `docs/adr/index.md` holds a row for each. Each row is 3773 characters
    wide.

## Related

- The `roadmap` memory, Workstream 7, items 3.8 and 5.8.
- The `plan-seed-networking-edge-cases` memory.
- The `plan-seed-premount-checkin` memory.
- The wiki pages `drone-agent-beta-networking-blockers-2026-12-08` and
  `roadmap-3-8-https-default-mismatch-full-trace`.
- ADR 262 (`docs/adr/262-*`): the `alwaysVisible` and `preventUnmount` flags.
- ADR 122: the beacon-to-coordinator TOFU pin.
- ADR 175: the beacon WebSocket local-only rule.

---

_Last updated: 2026-12-08. Written from a planning session on branch `rc/beta-1`
at HEAD `f98c8e93`. Source: two read-only audits (networking, tool mounting),
the two plan seeds, and the user's decisions D1 to D15._

---

## Outcome (2026-12-08) — COMPLETE

Executed on branch `rc/beta-1`, all 19 steps. All 14 validation criteria PASS.

**Shipped**

- `drone-swarm-common/src/coordinator-defaults.ts` (new): `DEFAULT_COORDINATOR_PORT`
  (3456) + `DEFAULT_COORDINATOR_USE_HTTPS` (true), exported from the barrel.
- Coordinator imports the shared constant (`DEFAULT_PORT`, `useHttps`). The
  coordinator default stays HTTPS; mTLS unchanged.
- Beacon: `coordinatorUseHttps` defaults to `true` via a new `readBoolEnv`
  helper; new `--no-coordinator-https` flag; default coordinator port 3456;
  corrected help text. `parseArgs`/`main` are now exported and guarded by an
  `import.meta.url === pathToFileURL(process.argv[1])` check (bin shim calls
  `main()`), the gateway/ADR-154 precedent, so `parseArgs` is unit-testable.
  `drone-beacon/bin/drone-beacon` now imports and calls `main()`.
- `useHttps` deleted from `ServerConfigFile`, `ALLOWED_KEYS`, and the validator;
  a config file with it is rejected with `unknown key "useHttps"`.
- `defaultMounted` on `DroneToolDefinition` + `DroneToolDescriptor`;
  `preventUnmount` added to the descriptor; all four descriptor sites copy both.
- Engine `mountDefaultMountedTools()` runs after `registerRuntimeMetaTools()`,
  using `mountTracked`.
- Persona filter keeps `defaultMounted` visible; the persona sweep skips a
  `preventUnmount` tool (no more refusal warning).
- `subagent__return` gets `defaultMounted: true, preventUnmount: true`.
- Bootstrap content corrected (troubleshooting items 1–3 removed; configuration
  key list; beacon/coordinator/multi-agent-swarm playbooks).
- ADRs 301 and 302 written; two 3773-char index rows added.
- `roadmap` items 3.8 and 5.8 marked done; `plan-seed-premount-checkin` marked
  RESOLVED; `plan-seed-networking-edge-cases` marked PARTLY DONE (items 1, 2, 3).

**Tests added**: `drone-beacon/test/cli-defaults.test.ts` (4),
`drone-agent/test/default-mounted-tools.test.ts` (4),
`drone-core/test/tool-registry.test.ts` (+2 descriptor-propagation);
`drone-swarm-common/test/config-file.test.ts` flipped to reject `useHttps`.

**Gate**: LSP clean; `pnpm run lint` exit 0; `pnpm -r run build` exit 0;
`tsc -p tsconfig.test.json` exit 0; `pnpm run test` 4985 passed / 19 skipped.

**Deviations** (best-judgement gaps in the plan)

- The plan did not say beacon `parseArgs` needed to be importable for Step 5.
  Importing `drone-beacon/src/index.ts` ran `main()` as a side effect, so this
  plan applies the ADR-154 pattern: `export` + an `import.meta.url` entry guard,
  and the bin shim invokes `main()`.
- The ADR format requested was "the format of ADR 300", whose frontmatter uses a
  multi-line `related:` flow list; prettier reformats these, so the two new ADRs
  use the form prettier accepts.
- `file__apply_diff` mis-applied several small edits (wrong-place landings, a
  no-op reported as success); the affected edits were redone with anchored Node
  scripts and verified. See the insights.
- `tsc -p tsconfig.test.json` (criterion 5) caught a real error the plan's own
  new test had: `engine.executeTool` returns `string | DroneToolResult`, so the
  test needed `toToolResultContent(...)`. This is exactly the ADR-299 gap.
