---
key: plan-distribute-mcp-server-configs-via-underlay
tags:
  - plan
  - mcp
  - config-underlay
  - secrets
  - drone-core
  - drone-coordinator
  - drone-agent
  - drone-coordinator-ui
  - allowlist
  - locked-design
created: 2026-12-28T21:33:39.416Z
updated: 2026-12-28T22:21:29.293Z
---

# Plan: Distribute MCP Server Configs Through the Swarm Config Underlay

## 1. What and why

The coordinator can push some config keys to every connected agent. It pushes the keys
through the beacon. This is the "config underlay". The allowlist for this is
`UNDERLAY_ALLOWLIST` in `drone-core/src/config-keys.ts`.

Today the allowlist does not contain `mcp.*`. Therefore the coordinator cannot push an
MCP server config to an agent. A user must edit `config.json` on every agent by hand.

This plan adds `mcp.servers.<id>` to the allowlist. After this change, a user sets one
MCP server entry in the coordinator UI. The entry then reaches every connected agent.

The user wants both credential methods:

- `${secret:NAME}` — the coordinator resolves it. The value never touches beacon disk.
- `${VAR}` — the agent resolves it from its own process environment.

## 2. Locked decisions

D1. Masking (option C).
Extend `maskSecretValue` for `mcp.servers.*` rows. The rules are:

- Mask all `headers` values when the row is `secret: true`.
- Mask a `headers` value always when the header name is `Authorization`, or ends in
  `-token` or `-key`, or is `x-api-key`.
- Mask all stdio `env` values when the row is `secret: true`.
- Mask `auth.clientSecret` always.
- Do not mask `auth.clientId`.
  Also write the rule in the docs: use a template for a credential, not a literal.

D2. Allowlist pattern `mcp.servers.*`. Whole-entry only.
The coordinator `PUT` accepts exactly three segments: `mcp.servers.<id>`. It rejects a
deeper key with HTTP 400. `mcp.enabled` stays local. The pattern does not match it.

D3. Both credential methods are allowed. No new machinery is necessary.

D4. Remote servers only. The coordinator rejects a distributed entry when:

- the entry has `command` or `args`, or
- `transport` is not `streamable_http`, or
- `url` is not a non-empty string.
  A local stdio server stays in the local config. Reason: a distributed stdio entry makes
  every agent run a command. That is a footgun. This is not a security boundary. The swarm
  has one user.

D5. One shared rule. Add one function to `drone-core`. The coordinator and the agent call
the same function. Therefore the beacon-local `/config` route is gated too.

D6. The underlay applies at session start. The MCP plugin subscribes to
`onLayersChanged`. On the first fire only, the plugin connects the servers that the
underlay added. It connects no other server. It disconnects nothing. It reconnects
nothing. A later change takes effect at the next session start.

D7. A local disk entry wins. `mcp.servers.<id>: null` in a local config deletes the
distributed entry. The disk layers apply after the underlay.

## 3. Important mechanism facts (read before you start)

The wiki page `drone-agent-swarm-config-underlay-pipeline-map-2026-12-28` says this change
is "one array element plus the UI mirror". That statement is wrong. Three blockers exist:

B1. `applyLiveSectionsInto` (`drone-agent/src/plugins/config/index.ts:294-306`) copies only
`providers`, `llm`, `compaction`, and `session`. It does not copy `mcp`. Therefore the
merged `mcp` value never reaches the live config.

B2. The MCP plugin captures the config at register time:
`const mcpConfig = registration.getConfig().mcp;` (`mcp/index.ts:166`). The plugin reads
this captured object at 18 sites. A new live object would not be seen.

B3. The MCP plugin connects servers in `onPluginsLoaded` (`mcp/index.ts:836`). The swarm
underlay applies in `onSessionStart` (`swarm/hooks.ts:307-312`). `index.tsx:385-386`
runs `onPluginsLoaded` first. Therefore the connect pass runs before the underlay
exists.

You cannot repair B3 with a hook order change. Two facts prove this:

- `onPluginsLoaded` and `onSessionStart` each fire one time per process.
- The engine ignores hook priority for `onSessionStart`
  (`plugin-engine.ts:1418`). The priority sort applies to `onShutdown` only.

`onLayersChanged` is the only mechanism that observes the underlay. The llm broker already
uses it (`llm/index.ts:911-916`, ADR 241). The MCP plugin must use it too.

`rebuild()` has one call site: `swarm/hooks.ts:312`. In a session without the swarm plugin,
`rebuild()` does not run. Therefore `onLayersChanged` does not fire from the underlay.
Therefore the plugin must keep the `onPluginsLoaded` connect as its baseline.

## 4. Steps

### S1. drone-core: add the allowlist pattern and the shared rule

Agent: code. Depends on: nothing.

File: `drone-core/src/config-keys.ts`

1. Append `'mcp.servers.*'` to `UNDERLAY_ALLOWLIST` (currently at line 103).

```ts
export const UNDERLAY_ALLOWLIST: string[] = [
  'providers.*',
  'llm.active',
  'llm.reasoningLevel',
  'compaction.enabled',
  'compaction.strategy',
  'session.guardrail.*',
  'mcp.servers.*',
];
```

2. Add the shared rule. This one function carries decisions D2, D4, and D5.

```ts
export const MCP_SERVER_ENTRY_KEY_PATTERN = /^mcp\.servers\.[^.]+$/;

export type McpEntryCheck = { ok: true } | { ok: false; reason: string };

export function checkDistributableMcpEntry(
  key: string,
  value: unknown
): McpEntryCheck {
  if (!key.startsWith('mcp.servers.')) {
    return { ok: true };
  }
  if (!MCP_SERVER_ENTRY_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      reason:
        'an MCP server entry must be a whole entry (mcp.servers.<id>); deeper keys are not distributable',
    };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'value is not a JSON object' };
  }
  const entry = value as Record<string, unknown>;
  if ('command' in entry || 'args' in entry) {
    return {
      ok: false,
      reason:
        'stdio MCP servers are not distributable; only streamable_http servers are',
    };
  }
  if (entry.transport !== 'streamable_http') {
    return { ok: false, reason: "transport must be 'streamable_http'" };
  }
  if (typeof entry.url !== 'string' || entry.url.trim() === '') {
    return { ok: false, reason: 'url must be a non-empty string' };
  }
  return { ok: true };
}
```

3. Export `MCP_SERVER_ENTRY_KEY_PATTERN`, `McpEntryCheck`, and
   `checkDistributableMcpEntry` from `drone-core/src/index.ts`, next to the existing
   `config-keys.js` exports (currently at `index.ts:107-115`).

4. Do NOT add `mcp.servers` to `KNOWN_CONFIG_KEYS`. That list controls the agent's
   `config.set` tool. It is a different surface. This plan does not change it.

5. Run `pnpm -r run build` before you continue. Dependent packages resolve `drone-core`
   from `dist/`.

Tests: `drone-core/test/` — add a case for each rule branch. Assert
`isUnderlayAllowed('mcp.servers.foo') === true` and
`isUnderlayAllowed('mcp.enabled') === false`.

### S2. Coordinator: extend masking

Agent: code. Depends on: nothing.

File: `drone-coordinator/src/mask.ts`

Add a function for an MCP server entry. Keep `maskScalar` unchanged.

```ts
const MASK_ALWAYS_HEADER = /^(authorization|.*-token|.*-key|x-api-key)$/i;

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(v => typeof v === 'string')
  );
}

export function maskMcpServerEntry(
  value: string,
  isSecretRow: boolean
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return maskScalar(value);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return maskScalar(value);
  }
  const entry = { ...(parsed as Record<string, unknown>) };

  if (isStringRecord(entry.headers)) {
    const headers: Record<string, string> = {};
    for (const [name, raw] of Object.entries(entry.headers)) {
      headers[name] =
        isSecretRow || MASK_ALWAYS_HEADER.test(name) ? maskScalar(raw) : raw;
    }
    entry.headers = headers;
  }

  if (isSecretRow && isStringRecord(entry.env)) {
    const env: Record<string, string> = {};
    for (const [name, raw] of Object.entries(entry.env)) {
      env[name] = maskScalar(raw);
    }
    entry.env = env;
  }

  if (
    isStringRecord(entry.auth) &&
    typeof entry.auth.clientSecret === 'string'
  ) {
    entry.auth = {
      ...entry.auth,
      clientSecret: maskScalar(entry.auth.clientSecret),
    };
  }

  return JSON.stringify(entry);
}
```

File: `drone-coordinator/src/routes/config.ts`

Add one helper. Use it at the three mask sites (currently lines 19, 36, 144).

```ts
function maskForRead(key: string, value: string, secret: boolean): string {
  if (key.startsWith('mcp.servers.')) {
    return maskMcpServerEntry(value, secret);
  }
  return secret ? maskSecretValue(value) : value;
}
```

Replace `entry.secret ? maskSecretValue(entry.value) : entry.value` with
`maskForRead(entry.key, entry.value, entry.secret)`.

Note: masking affects the UI read endpoints only. The stored value stays raw. The
distribution payload does not mask. It resolves. Keep this behavior.

Tests: `drone-coordinator/test/routes/config.test.ts` — assert that a `secret: true` MCP row
masks all `headers` and `env` values, that `Authorization` is masked on a non-secret row,
that `auth.clientSecret` is masked, that `auth.clientId` is not masked, and that a
whole-value `${VAR}` header survives.

### S3. Coordinator: validate a distributed MCP entry at save time

Agent: code. Depends on: S1.

File: `drone-coordinator/src/routes/config.ts`

Add this block in `PUT /config/:key`, after the existing `providers.` block
(currently lines 82-107), before the secret-reference check.

```ts
if (
  typeof value === 'string' &&
  value.trim() !== '' &&
  key.startsWith('mcp.servers.')
) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (err) {
    parsed = err;
  }
  if (parsed instanceof Error) {
    return reply.code(400).send({
      error: `Config key "${key}" must be a JSON object: ${parsed.message}`,
    });
  }
  const check = checkDistributableMcpEntry(key, parsed);
  if (!check.ok) {
    return reply.code(400).send({
      error: `Config key "${key}" is not distributable: ${check.reason}`,
    });
  }
}
```

Import `checkDistributableMcpEntry` from `drone-core`.

Tests: `drone-coordinator/test/routes/config.test.ts` — assert 400 for a deep key
(`mcp.servers.foo.headers`), 400 for a stdio entry, 400 for a missing `url`, 400 for a
non-object value, and 200 for a valid streamable_http entry.

### S4. Agent: propagate `mcp` in the live config

Agent: code. Depends on: nothing.

File: `drone-agent/src/plugins/config/index.ts`

Add one line to `applyLiveSectionsInto` (currently lines 294-306).

```ts
function applyLiveSectionsInto(
  shared: DroneAgentConfig,
  merged: DroneAgentConfig
): void {
  shared.providers = merged.providers;
  shared.llm = merged.llm;
  shared.compaction = merged.compaction;
  shared.session = merged.session;
  shared.mcp = merged.mcp;
}
```

This is blocker B1. Do not change the function in any other way.

Tests: `drone-agent/test/config-plugin.test.ts` — extend the `applyLive` case. Assert that a
partial with an `mcp` section lands on the shared object.

### S5. Agent: gate a distributed MCP row in the underlay

Agent: code. Depends on: S1.

File: `drone-agent/src/plugins/swarm/config.ts`

1. Add a field to `BeaconConfigInjector`, next to `warnedUnresolvedKeys`:

```ts
private warnedInvalidKeys = new Set<string>();
```

2. In `inject()`, after the `isUnderlayAllowed` check and before `resolveEnvTemplates`,
   add the shared rule:

```ts
if (entry.key.startsWith('mcp.servers.')) {
  const check = checkDistributableMcpEntry(entry.key, parsed);
  if (!check.ok) {
    if (!this.warnedInvalidKeys.has(entry.key)) {
      this.warnedInvalidKeys.add(entry.key);
      this.warn(`Dropping underlay entry "${entry.key}": ${check.reason}`);
    }
    continue;
  }
}
```

Import `checkDistributableMcpEntry` from `drone-core`.

This is decision D5. It closes the beacon-local `/config` route. That route merges
swarm-scope rows and beacon-local rows into one flat list. The agent cannot tell them apart.

Tests: `drone-agent/test/swarm/config-injector.test.ts` — assert that a `mcp.servers.foo` row
with a stdio entry is dropped and warned, that a deep key is dropped and warned, that a valid
row nests into `mcp.servers.foo`, and that the existing
`skippedKeys === ['systemPrompt', 'mcp.enabled']` case is unchanged.

### S6. Agent: make the MCP plugin read live config and reconcile the underlay

Agent: code. Depends on: S4.

File: `drone-agent/src/plugins/mcp/index.ts`

1. Add the config dependency to the plugin metadata (currently lines 153-164). The
   capability request throws when the id is not declared (ADR 241 gotcha).

```ts
dependencies: [
  { id: 'llm', optional: true },
  { id: 'persona', optional: true },
  { id: 'config', optional: true },
],
```

2. Replace the register-time capture (line 166) with a live getter. This is blocker B2.

```ts
const getMcpConfig = (): DroneMcpConfig => registration.getConfig().mcp;
```

Replace each `mcpConfig.X` read with `getMcpConfig().X`. There are 18 sites (lines 382-388,
446, 448, 468, 676, 750, 827-829, 837-861).

3. Add the subscriber. Put it after the `getMcpConfig` definition.

```ts
const configCap = registration.request<DroneConfigCapability>('config');
let underlayReconciled = false;

async function connectUnderlayServers(): Promise<void> {
  const cfg = getMcpConfig();
  if (!cfg.enabled) {
    return;
  }
  const roots = buildRoots();
  for (const [serverId, serverConfig] of Object.entries(cfg.servers)) {
    if (serverConfig === null || connections.has(serverId)) {
      continue;
    }
    await connectServer(serverId, serverConfig, roots);
  }
}

if (configCap?.onLayersChanged) {
  configCap.onLayersChanged(() => {
    if (underlayReconciled) {
      return;
    }
    underlayReconciled = true;
    void connectUnderlayServers();
  });
}
```

Keep the `onPluginsLoaded` connect pass unchanged. It is the baseline for a session without
the swarm plugin.

This is decision D6. It connects added servers one time only. It disconnects nothing.

Note: the first `onLayersChanged` fire normally comes from the swarm `rebuild()` at session
start. A first-run wizard session calls `applyLive` first. In that session there is no swarm
underlay. Therefore the guard is safe.

Tests: `drone-agent/test/mcp.test.ts` — assert that a server present only in the underlay is
connected once after the first `onLayersChanged` fire, and that a second fire connects
nothing new.

### S7. Coordinator UI: mirror the allowlist and add a parity test

Agent: code. Depends on: S1.

File: `drone-coordinator-ui/src/lib/config-completions.ts`

Add `'mcp.servers.*'` to `ALLOWLIST_PATTERNS` (currently lines 8-15).

File: `drone-coordinator-ui/src/lib/config-completions.test.ts`

Add one test. Read `drone-core/src/config-keys.ts` as text. Extract the entries of the
`UNDERLAY_ALLOWLIST` array. Assert that the extracted list equals `ALLOWLIST_PATTERNS`.

This test fails when the two lists drift. The user agreed that the shared-module move is a
later task, not this one. Record that follow-up in the ADR.

### S8. Docs and ADR

Agent: code. Depends on: S1-S7.

1. `docs/agents/swarm-plugin.md` — add `mcp.servers.*` to the allowlist sentence
   (currently line 26).

2. `docs/agents/mcp-plugin.md` — add a section "Distributed MCP servers". State:
   - Only `streamable_http` entries are distributable. A stdio server stays in local config.
   - Use `${secret:NAME}` or `${VAR}` for a credential. Do not write a literal.
   - The underlay applies at session start. A change takes effect at the next session start.
   - A distributed entry adds a server. It does not remove or reconnect a server.
   - A local `mcp.servers.<id>: null` deletes a distributed entry.
     Also remove the stale "Known gap" note that says per-server `allowedTools` is never
     enforced. It is enforced at `mcp/index.ts:592-596`.

3. Write ADR `docs/adr/336-distribute-mcp-server-configs-via-underlay.md`. Number 335 is
   taken. Add the index row to `docs/adr/index.md`. Record: the three blockers, decisions
   D1-D7, and the follow-up to move the allowlist mirror into shared code.

4. Correct the wiki page `drone-agent-swarm-config-underlay-pipeline-map-2026-12-28`. The
   sentence "one array element plus the UI mirror" is wrong. Add the three blockers.

### S9. Review gate

Agent: review. Depends on: S1-S8.

Check the diff against this plan. Confirm:

- The shared rule is called at both sites.
- The agent gate is in `inject()`, not only in the coordinator route.
- `mcp.enabled` is still refused.
- No stdio entry can reach an agent through any route.
- The masking rules match D1.
- `KNOWN_CONFIG_KEYS` is unchanged.

### S10. Final validation

Agent: code. Depends on: S1-S9.

Run the full validation. Check every item in section 5. Fix every failure. Do not mark the
work complete until every item passes.

## 5. Validation criteria

1. The language server reports no errors. Check every touched package.
2. `pnpm -r run build` passes with no errors.
3. `pnpm run lint` passes with no errors.
4. `pnpm run test` passes.
5. `tsc -p tsconfig.test.json` passes. A build and a test run do not type-check test files
   (ADR 299).
6. New tests exist for each of these:
   - `checkDistributableMcpEntry` — every rule branch.
   - Coordinator `PUT` — deep key, stdio entry, missing url, non-object, valid entry.
   - Coordinator masking — headers, env, `auth.clientSecret`, `auth.clientId`, `${VAR}`.
   - Agent underlay gate — dropped stdio row, dropped deep key, accepted valid row.
   - Agent live config — `mcp` lands on the shared object.
   - MCP plugin — add-only reconcile on the first fire, no-op on the second fire.
   - UI parity — the mirror equals `UNDERLAY_ALLOWLIST`.
7. Each new test fails when you revert its change. Prove this for at least the shared rule
   and the agent underlay gate.
8. `isUnderlayAllowed('mcp.enabled')` is false. `isUnderlayAllowed('mcp.servers.foo')` is
   true.
9. A `mcp.servers.foo` row with a `command` field is refused by the coordinator and dropped
   by the agent.
10. The project memory and the wiki page correction are committed with the change.

---

# EXECUTION SUMMARY (2026-12-28) — COMPLETE

Branch: `feat/distribute-mcp-server-configs` (base `origin/rc/beta-1` = `cc691ee8`).
11 commits. All validation criteria pass.

## Steps executed
- S1 `90260ea3`+`6bb3d15b` drone-core: `'mcp.servers.*'` on `UNDERLAY_ALLOWLIST`;
  `checkDistributableMcpEntry` + `MCP_SERVER_ENTRY_KEY_PATTERN` + `McpEntryCheck`; exported.
  New `drone-core/test/config-keys.test.ts` (16 tests).
- S2 `f1e72a08` coordinator: `maskMcpServerEntry`; `maskForRead` helper at the 3 read sites.
- S3 `e10aa6f9` coordinator: PUT validates `mcp.servers.*` via the shared rule (400).
- S4 `7311df8b` agent: `applyLiveSectionsInto` copies `shared.mcp` (blocker B1).
- S5 `e16b707a` agent: underlay row loop gates `mcp.servers.*` (blocker D5).
- S6 `c1a3066b` agent: MCP plugin live `getMcpConfig()` getter (blocker B2), `config`
  optional dependency, first-fire add-only `onLayersChanged` reconcile (blocker B3).
- S7 `d98ec9b0` UI: mirror + a parity test that reads drone-core's allowlist as text.
- S8 `a008648b` docs: ADR 336 + index row; `swarm-plugin.md`; a "Distributed MCP Servers"
  section in `mcp-plugin.md`.
- S9 `8c62b649` review-gate fixes: B1 (test helper type), B2 (per-value masking, so a
  non-string sibling cannot disable masking), S1 (no fixed-tick barrier), S2 (a test that
  drives the real `rebuild()` path), S3 (latch only when a fire has an unconnected server).
- `843e0eb5` prettier reformat from `pnpm run lint`.

## Deviations from the plan (all justified)
1. **The plan said "one array element plus the UI mirror".** Wrong. Three plumbing blockers
   (B1/B2/B3) were fixed; the plan's §3 already recorded them, but its §1 wording undercounted.
2. **D5's predicate is `checkDistributableMcpEntry` (returns `McpEntryCheck`), not a boolean
   `isDistributableMcpServerEntry`.** The plan's own S1 code sample names the former; the D5
   prose names the latter. The code sample won.
3. **S8 said to DELETE the `allowedTools` "never enforced" note.** WRONG — the note is
   accurate. Kept it. See insight below.
4. **Masking hardened beyond the plan's sample.** The plan's `isStringRecord` gate meant a
   non-string sibling in `headers`/`env` disabled masking for the whole map (a real leak).
   Now masked per value.

## Environment issue hit
The `git__branch create` tool returned "ok" but did NOT switch branches (documented in
`~/.drone-agent/HOST.md`). The first 9 commits landed on `rc/beta-1`. Fixed by
fast-forwarding the feature branch to the work and `git branch -f rc/beta-1 origin/rc/beta-1`.
Verified `origin/rc/beta-1` was never touched.

## Validation (all green on the final tree)
- LSP: clean. `pnpm -r run build`: clean. `pnpm run lint`: clean.
- `pnpm run test`: 5529 passed, 19 skipped, 0 failed.
- `tsc -p tsconfig.test.json`: clean (this is what caught blocker B1).
- Revert proof: removing the allowlist entry fails 2 drone-core tests; removing the agent
  gate fails 4 drone-agent tests.
- `isUnderlayAllowed('mcp.enabled') === false`; `isUnderlayAllowed('mcp.servers.foo') === true`.
- `KNOWN_CONFIG_KEYS` byte-identical to base.

## Durable output
- ADR `docs/adr/336-distribute-mcp-server-configs-via-underlay.md`.
- Wiki page `drone-agent-swarm-config-underlay-pipeline-map-2026-12-28` corrected (bottom
  line + hazard 6).

## Follow-ups (not done)
- Move the UI allowlist mirror into a shared module (the parity test guards it meanwhile).
- Live mid-session reconcile of added/removed MCP servers (D6 is session-start, add-only).
- `checkDistributableMcpEntry` could also gate `normalizeFlatUnderlay` (its only caller is
  already gated, so it is defense-in-depth, not a live hole).