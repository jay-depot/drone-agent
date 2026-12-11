---
key: plan-bootstrap-content-truth-fixes
tags:
  - plan
  - bootstrap
  - documentation
  - beta
  - gateway
  - swarm
  - playbooks
created: 2026-12-11T19:41:39.273Z
updated: 2026-12-11T20:14:21.660Z
---

# Plan: Bootstrap Content Truth Fixes

## Status

COMPLETE (2026-12-11). All 20 steps executed; all 14 validation criteria verified. Commits on `rc/beta-1`: `5e260569` (content), `009acf48` (docs), `ccb24633` (gates).

### Outcome

Every step landed. The review at step 19 found four defects in the executor's
own work, all fixed before commit:

1. `architecture.md` said the gateway needs a token only for a *remote*
   coordinator. Wrong: it needs one on every host, because it has no loopback
   certificate auto-read and an HTTPS call with no pin is refused.
2. `troubleshooting.md` said "only" the web UI uses port 8080. Wrong: `mcp-swarm`
   and `drone-swarm-project` default to it too.
3. `beacon.md` still had `--plugin swarm` without `--plugin persona` in its
   Verify section, which throws at startup.
4. **The persona gate did not bite.** It checked per page, so `beacon.md` passed
   because `persona` appeared in step 6 while a broken line elsewhere was
   excused. Rewritten to check per command block, via a new `commandBlocks()`
   helper. Verified by injecting the break: it now reports both bad lines.

Lesson recorded: a gate must be proven by injecting the failure it claims to
catch. Writing the gate is not the same as it biting. The first version of the
per-page check would have gone green forever.

## Summary

The `bootstrap` plugin gives the agent a knowledge base and seven setup playbooks. The content has drifted from the code. Some items give commands that do not exist. Some items give wrong ports. Some items claim a capability that no tool provides.

This plan corrects the content so that it describes the software that exists now. It also adds a test gate. The gate stops the drift when a later change adds a tool or a port.

This plan changes **documentation and tests only**. It changes no runtime behaviour.

## Why

The plugin is opt-in. A user starts it with `--plugin bootstrap` and asks the agent for setup help. The agent reads an item and follows it. If the item names a flag that the code ignores, the user gets a silent failure. The default port then hides the failure. This is worse than no documentation.

## Decisions taken

| #   | Decision                              | Answer                                                                                                                                                                                                                                    |
| --- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Swarm trust and connection drift      | **Fix the documentation only.** Describe pre-approval tokens for a remote coordinator. Describe automatic certificate pinning for a loopback coordinator. Do **not** add or restore a beacon flag. Do **not** change `drone-beacon` code. |
| 2   | Plugin and provider activation claims | **Document the real path.** `config__set` with key `enabledPlugins.<id>` writes the entry. The entry applies at the next start. `--plugin <id>` applies to the current session. Remove the `enablePlugin` claim.                          |
| 3   | Playbook prerequisites                | **Add the prerequisites, and add the test gate.** Each playbook must name the opt-in plugins that it needs. `playbook-tools.test.ts` must fail when a playbook uses a tool from an opt-in plugin and does not name that plugin.           |
| 4   | Gateway and troubleshooting drift     | **Correct all copies.** Correct the gateway playbook, `drone-gateway/README.md`, `knowledge/architecture.md`, and `knowledge/troubleshooting.md`. Add the remote-coordinator pre-approval step to the gateway playbook.                   |

## Scope boundary

In scope:

- `drone-agent/src/plugins/bootstrap/content/knowledge/*.md`
- `drone-agent/src/plugins/bootstrap/content/playbooks/*.md`
- `drone-agent/test/plugins/bootstrap/playbook-tools.test.ts`
- `drone-agent/test/plugins/bootstrap/content-truth.test.ts` (new file)
- `drone-beacon/README.md`
- `drone-gateway/README.md`
- `docs/agents/bootstrap-plugin.md`
- `docs/agents/dynamic-plugin-enabling.md`
- `docs/adr/294-bootstrap-kb-and-playbooks.md` (one sentence only)

Not in scope:

- Any runtime code in `drone-agent`, `drone-beacon`, `drone-coordinator`, `drone-gateway`, or `drone-swarm-common`.
- A plugin-enable tool. See the seed `plan-seed-plugin-enable-tool`.
- New knowledge base items or new playbooks. See the seed `plan-seed-bootstrap-kb-expansions`.
- ADR 118 and ADR 122. They are historical records of a mechanism that ADR 317 replaced. Do not edit them.

## Verified facts

The executor must rely on these facts. Do not re-derive them unless a check fails.

### Beacon flags

`drone-beacon` parses these flags (`drone-beacon/src/index.ts:175-230`): `--port`, `--config-file`, `--host`, `--db`, `--config-dir`, `--coordinator-host`, `--coordinator-port`, `--coordinator-https`, `--no-coordinator-https`, `--id`, `--name`, `--https`, `--no-https`, `--spawn-agent-path`, `--spawn-timeout-ms`, `--max-concurrent-spawns`, `--sync-interval-minutes`, `--rate-limit-max`, `--rate-limit-window-ms`, `--pre-approval-token-path`, `--help`.

There is **no** `--confirm-coordinator-fingerprint` branch. The function `confirmCoordinatorFingerprint` does not exist in any source file. Do not add either one.

Beacon defaults: listening port 3457 (`drone-beacon/src/index.ts:97`). Coordinator port 3456 (`drone-swarm-common/src/coordinator-defaults.ts:8`). Coordinator HTTPS on (`drone-swarm-common/src/coordinator-defaults.ts:11`, `DEFAULT_COORDINATOR_USE_HTTPS = true`).

### How the beacon trusts the coordinator

Two paths exist (`drone-beacon/src/coordinator-trust.ts:32-60`):

1. **Loopback path.** The coordinator runs on the same host. The beacon reads `~/.drone-coordinator/coordinator-cert.pem` and pins it. The beacon saves the pin to `coordinator-trust.json`. No operator action is necessary.
2. **Pre-approval token path.** The coordinator runs on a different host. The operator mints a token from the coordinator web page "Pre-approval tokens". The operator passes the token file with `drone-beacon --pre-approval-token-path <path>`. Redemption pins the certificate, saves it to `coordinator-trust.json`, and sets the beacon trust row to approved (`drone-swarm-common/src/pre-approval-redeem.ts`, `drone-coordinator/src/routes/pre-approval-tokens.ts:100-120`).

Approval and fingerprint confirmation are **one action** in the token path. `db.confirmBeaconFingerprint` and `db.approveBeaconById` run in the same redemption request. The operator does not approve a beacon a second time.

### How an agent connects to a beacon

The agent flags are `--swarm`, `--beacon-host <h>`, `--beacon-port <p>`, `--beacon-https`, `--no-beacon-https`, `--beacon-cert-path <path>` (`drone-agent/src/cli.ts:228-246`).

The config section is `swarm` with keys `beaconHost`, `beaconPort`, `beaconUseHttps`, `beaconCertPath`, `sessionId` (`drone-agent/src/plugins/swarm/config.ts:16-22`).

Defaults: host `localhost`, port 3457, no HTTPS (`drone-agent/src/plugins/swarm/config.ts:24-25`).

A flag that has the form `--<plugin>.<flag>` is parsed (`drone-agent/src/cli.ts:348-366`) and stored in `pluginFlags`. The swarm plugin never reads it. `--swarm.beacon-url` is therefore **silently ignored**.

### Plugin enablement

`config__set` accepts `enabledPlugins.<id>` (`drone-agent/src/plugins/config/index.ts:125`). It writes a boolean.

`--plugin <id>` accepts comma-separated names and repeated flags. It writes a `true` override before engine start (`drone-agent/src/index.tsx:175-180`).

No tool exposes `enablePlugin`. `enablePlugin` exists only on the engine (`drone-agent/src/runtime/plugin-engine.ts:81`, `:771`, `:1356`).

Plugin defaults: `ollama` is the only default-enabled protocol plugin (`drone-agent/src/plugins/ollama/index.ts:23`). `openai`, `anthropic`, `openrouter`, and `echo` are opt-in. `file`, `cron`, `swarm`, `persona`, `skills`, `memory`, and `search` are opt-in.

**The swarm plugin has a required dependency on `persona`.** Enabling `swarm` alone throws `Plugin swarm requires missing or disabled dependency persona` (`drone-agent/src/plugins/swarm/index.ts:122-124`, checked at `drone-agent/src/runtime/plugin-engine.ts:424-431`). The playbooks that connect an agent to a beacon must therefore say `--plugin swarm --plugin persona`.

### Gateway transport

The gateway is a swarm extension node (`docs/adr/256-gateway-swarm-extension.md`). It connects to the coordinator's **primary (swarm) port** — the same port a beacon uses: 3456 by default, `https://` by default (`drone-swarm-common/src/coordinator-defaults.ts:8-11`).

It authenticates with its extension node identity. It uses no shared secret and no coordinator web token. The `coordinatorToken` key was removed and is now a hard error (`drone-gateway/README.md:114-118`).

On the primary port the node presents an mTLS client certificate. `createExtensionNode` starts client-cert enrollment and renewal whenever `coordinatorUrl` starts with `https:` (`drone-swarm-common/src/extension-server.ts:183-211`, ADR 317), and pins the coordinator certificate as the `ca` value (`:150-157`, ADR 316).

A remote node registers as pending. A **pre-approval token** pre-approves it. The operator mints a token on the coordinator "Pre-approval tokens" page, then runs the node once with `--pre-approval-token-path <file>`. The node registers, redeems the token, and exits. Later starts connect with no manual approval (`drone-swarm-common/src/pre-approval-redeem.ts`, `drone-coordinator/src/routes/pre-approval-tokens.ts`, ADR 258). The gateway accepts the flag (`drone-gateway/src/index.ts:35-63`).

A second and older transport also exists. The coordinator's web port (8080, unencrypted, loopback-only) accepts a node that claims its id and is auto-approved as a loopback caller (ADR 257). Both servers mount the reverse channel (`drone-coordinator/src/index.ts:419-421`). That path works only for a node on the same host. Do not document it as the way to reach a remote coordinator.

**Corrected 2026-12-11.** `docs/agents/swarm-extensions.md` previously said an extension must use the web port and that the primary port "leaves it pending forever", while the same file's gateway example used the primary port. That contradiction is **already fixed** in this session; the executor does not need to touch that file. The corrected text now describes the primary port as the transport, the enrollment loop (ADR 317), and pre-approval tokens (ADR 258), and labels the web port as the older loopback-only transport.

Gateway conversation files require a `conversationId` field. The loader skips a file without it and logs a warning (`drone-gateway/src/config/load.ts:671-686`). The wildcard value is `conversationId: "*"`. The wildcard file is normally named `_default_.json` (`drone-gateway/README.md:79`).

The gateway accepts `--pre-approval-token-path <path>` for a remote coordinator (`drone-gateway/src/index.ts:35-63`, `:148-165`).

### Manifest size

`content/manifest.json` holds **18** items: 9 reference, 7 playbook, 2 template. `drone-agent/test/plugins/bootstrap/content-manifest.test.ts:27` asserts 18.

## Steps

Each step is atomic. Each step has one owner. Run the steps in the order given unless a step says otherwise.

### Step 1 — `knowledge/plugins.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/knowledge/plugins.md`

1a. Delete the duplicated paragraph. Lines 29-33 contain the same two sentences twice. Keep one copy.

1b. Correct the default-enabled list at lines 24-25. Remove `the protocol plugins`. Use this text:

```
- A **default-enabled** plugin is on in a plain session. Examples: `config`,
  `llm`, `exec`, `macros`, `mcp`, `ollama`, `startup`.
```

1c. Add one sentence after that list. Use this text:

```
Of the protocol plugins, only `ollama` is on by default. `openai`, `anthropic`,
`openrouter` and `echo` are opt-in. The first-run setup turns on the protocol
plugin that you select.
```

1d. Replace item 3 of "How to enable a plugin" (lines 44-45) with this text:

```
3. **From a session, for the next start.** Ask the agent to write the entry. The
   agent calls `config__set` with the key `enabledPlugins.<id>` and the value
   `true`. The plugin is on at the next start of the agent. No tool can turn a
   plugin on in the running session.
```

1e. Replace the last sentence of "Writing your own plugin" (lines 58-59) with this text:

```
Ask the agent to help you write one. It can write the file and add the plugin to
a config scope. You start the agent again to load it.
```

### Step 2 — `knowledge/providers-and-models.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/knowledge/providers-and-models.md`

Replace lines 8-10 with this text:

```
A **protocol** is a wire format. The built-in protocols are `ollama`, `openai`,
`openrouter`, `anthropic`, and `echo`. Each one ships as a plugin. Only the
`ollama` plugin is on by default; the others are opt-in. Turn one on with
`--plugin <protocol>` or with `enabledPlugins.<protocol>` in a config file. A
protocol plugin does nothing until a provider uses it.
```

### Step 3 — `knowledge/configuration.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/knowledge/configuration.md`

In section "Server config keys", add `ca` to the list of top-level keys, after `wikiIndex`. Use this text for the section body:

```
A beacon or coordinator config file accepts these top-level keys: `port`,
`host`, `webPort`, `webHost` (coordinator only), `dbPath`,
`autoApproveBeacons` (coordinator only), `sessionEnd`, `spawnRoots` (beacon
only), `embedding`, `ranking`, `wikiIndex` (beacon only), and `ca` (coordinator
only; it sets the client certificate lifetime for the swarm CA). An unknown key
is rejected at startup, and every problem is listed at once.
```

Source: `drone-swarm-common/src/config-file.ts:137-150`.

### Step 4 — `knowledge/architecture.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/knowledge/architecture.md`

Replace the last sentence of the `drone-gateway` section (lines 40-41) with this text:

```
The gateway is a separate program. It connects to the coordinator as an
extension node, over the coordinator's swarm port (3456 by default), the same
port a beacon uses. It proves its identity with a client certificate, so it
needs no shared secret and no password. A coordinator on another host must
approve the gateway once; you do that with a pre-approval token.
```

### Step 5 — `knowledge/troubleshooting.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/knowledge/troubleshooting.md`

Replace the port bullet at lines 55-56 with this text:

```
- Confirm the port on both sides. The coordinator listens on 3456, and the
  beacon dials 3456 by default. The beacon listens on 3457. The gateway also
  dials 3456, because it is an extension node on the swarm port. Only the
  coordinator web interface uses the web port, 8080 by default.
```

### Step 6 — `knowledge/swarm.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/knowledge/swarm.md`

Replace the whole "Trust and approval" section (lines 37-45) with this text:

```
## Trust and approval

The beacon must trust the coordinator before it sends swarm data. The beacon
pins the coordinator's TLS certificate. There are two ways to get the pin.

**The coordinator is on the same host.** Nothing to do. The beacon reads
`~/.drone-coordinator/coordinator-cert.pem` at startup and pins it. It saves the
pin in `~/.drone-beacon/coordinator-trust.json` and uses it again at the next
start.

**The coordinator is on another host.** Use a pre-approval token. Open the
coordinator web interface and go to the "Pre-approval tokens" page. Make a
token and save the token file on the beacon host. Start the beacon with
`--pre-approval-token-path <token-file>`. The beacon registers, redeems the
token, and pins the certificate. Then it can sync.

Redemption approves the beacon. You do not approve it a second time. The
coordinator can also approve new beacons automatically when you set
`autoApproveBeacons: true` in its config file. Use that only on a trusted
network.
```

### Step 7 — `playbooks/beacon.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/playbooks/beacon.md`

7a. Replace steps 4, 5 and 6 (lines 25-35) with these steps. Keep the numbering and the markdown style of the file:

```
4. Connect a coordinator, when you have one. Start the beacon with
   `--coordinator-host <coordinator-host>`. It dials the coordinator on port
   3456 over HTTPS. Those are the coordinator defaults, so no other flag is
   needed. Add `--no-coordinator-https` only if the coordinator runs with
   `--no-https`.
5. Give the beacon trust in the coordinator. On the same host, the beacon reads
   the coordinator certificate by itself. When the coordinator is on another
   host, make a pre-approval token on the coordinator web page "Pre-approval
   tokens", save the token file here, and start the beacon with
   `--pre-approval-token-path <token-file>`. The redemption pins the certificate
   and approves the beacon.
6. Point an agent at the beacon. Start the agent with
   `drone-agent --plugin swarm --plugin persona --beacon-host 127.0.0.1 --beacon-port 3457`.
   The `swarm` plugin needs the `persona` plugin, so name both.
```

7b. Replace the last bullet of "Verify" (lines 45-46) with this text:

```
- Look at the agent's swarm status line. It shows the beacon address and the
  agent id after the beacon answers.
```

### Step 8 — `playbooks/coordinator.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/playbooks/coordinator.md`

8a. Replace steps 6, 7 and 8 (lines 34-42) with these steps:

```
6. Get the web token. Run `drone-coordinator --show-web-token` to read the
   current token, or `--generate-web-token` to make a new one. Keep it private.
   It opens the web interface only.
7. Make the beacon trust the coordinator. On this host, a beacon reads the
   coordinator certificate by itself. For a beacon on another host, open the
   "Pre-approval tokens" page in the web interface, make a token, and move the
   token file to that beacon host. Start that beacon with
   `--pre-approval-token-path <token-file>`.
8. Check the beacon list. Run `drone-coordinator list-beacons`. Each beacon
   shows its trust state. A beacon that redeemed a token shows as approved.
```

8b. Replace the "A beacon stays pending" bullet in "Common problems" (lines 58-59) with this text:

```
- **A beacon stays pending.** The beacon has no pinned coordinator certificate,
  so it has not confirmed the coordinator. Give it a pre-approval token, or run
  the coordinator on the same host as the beacon.
```

### Step 9 — `playbooks/multi-agent-swarm.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/playbooks/multi-agent-swarm.md`

9a. Replace steps 3, 4 and 5 (lines 26-36) with these steps:

```
3. Give each beacon trust in the coordinator. On the coordinator host, open the
   "Pre-approval tokens" page and make one token for each beacon host. Move each
   token file to its beacon host and start the beacon with
   `--pre-approval-token-path <token-file>`. Redemption pins the certificate and
   approves the beacon.
4. Check the beacon list. On the coordinator host run
   `drone-coordinator list-beacons`. Each beacon shows as approved. To skip this
   step on a trusted network, set `autoApproveBeacons: true` in the coordinator
   config file.
5. Connect an agent to its beacon. On each machine start the agent with
   `drone-agent --plugin swarm --plugin persona --beacon-host 127.0.0.1 --beacon-port 3457`.
```

9b. Replace the bullet at line 46 with this text:

```
- Open an agent's swarm status. It shows the beacon address and the agent id.
```

9c. Replace the last "Common problems" bullet (lines 54-56) with this text:

```
- **An agent shows no swarm resources.** The agent did not connect to its
  beacon. Confirm `/plugins` shows `swarm` on, and confirm `--beacon-host` and
  `--beacon-port` name the local beacon.
```

### Step 10 — `playbooks/gateway-chat-agents.md` (owner: coder)

File: `drone-agent/src/plugins/bootstrap/content/playbooks/gateway-chat-agents.md`

10a. Replace the "What you need" section (lines 10-14) with this text:

```
- A running coordinator with its swarm port open (3456 by default).
- A chat platform account and credentials for a bot (Matrix today).
- The gateway built (`pnpm -r run build` from the repo root).
- A pre-approval token. The gateway always needs one when the coordinator uses
  HTTPS, which is the default. See step 5. The gateway does not use the
  coordinator web token.
```

10b. Replace step 2 (lines 21-25) with this step:

```
2. Create the gateway config. Write `~/.drone-gateway/config.json` with the
   coordinator's swarm address, for example
   `{"coordinatorUrl": "https://127.0.0.1:3456"}`. Use the swarm port, the same
   one a beacon uses, and the `https://` scheme. Set `agentPath` to the full
   path of the `drone-agent` binary if it is not on the gateway's PATH. Ask the
   agent to write the file with `file__write`.
```

10c. Replace step 4 (lines 31-35) with this step:

```
4. Assign an agent to a conversation. Write
   `~/.drone-gateway/adapters/<adapter-id>/conversations/_default_.json`. The
   file must hold a `conversationId` field. Use `"*"` to catch every chat. Add a
   `controlSurfaces` array with one `persona-assignment` entry: a `personaId`
   and a `config` with `workingDir`. A file without `conversationId` is skipped
   with a warning in the log.
```

10d. Add a new step 5 after that step. Increase the number of the later steps. Use this text for the new step:

```
5. Give the gateway trust in the coordinator, when it runs on another host. Make
   a pre-approval token on the coordinator web page "Pre-approval tokens". Run
   `drone-gateway --pre-approval-token-path <token-file>`. This is a one-shot
   run: it registers, redeems the token, writes
   `<swarmExtension.dataDir>/coordinator-trust.json`, and exits. Start the
   gateway again after that.
```

10e. Replace the "The agent cannot reach the coordinator" bullet (lines 54-56) with this text:

```
- **The gateway cannot reach the coordinator.** One of three causes. The
  `coordinatorUrl` is wrong. The coordinator swarm port (3456 by default) is not
  open. Or the gateway has no pinned coordinator certificate, in which case an
  HTTPS call fails with "HTTPS peer requires a pinned certificate". Run the
  pre-approval token step again.
```

### Step 11 — Playbook prerequisites (owner: coder)

11a. File: `drone-agent/src/plugins/bootstrap/content/playbooks/memory-ingest.md`. Add this bullet to "What you need" (after line 16):

```
- A session started with the `file` and `cron` plugins. The steps below call
  `file__write` and `cron__ensure`, and both plugins are opt-in. Start the agent
  with `drone-agent --plugin bootstrap --plugin file --plugin cron`.
```

11b. File: `drone-agent/src/plugins/bootstrap/content/playbooks/gateway-chat-agents.md`. Add this bullet to "What you need":

```
- A session started with the `file` plugin, because step 2 calls `file__write`.
  Start the agent with `drone-agent --plugin bootstrap --plugin file`.
```

### Step 12 — `drone-beacon/README.md` (owner: coder)

File: `drone-beacon/README.md`

12a. Delete the row for `--confirm-coordinator-fingerprint` (line 43). No such flag exists.

12b. Correct the `--coordinator-port` row (line 41). The default is 3456, not 3458. The text "defaults to beacon port + 1" is wrong. Use:

```
| `--coordinator-port`                | 3456                         | Port of the coordinator to connect to                              |
```

12c. Correct the `--coordinator-https` row (line 42). The default is on. Use:

```
| `--coordinator-https`               | true                         | Use HTTPS for the coordinator connection (use `--no-coordinator-https` to disable) |
```

Sources: `drone-swarm-common/src/coordinator-defaults.ts:8-11`, `drone-beacon/src/index.ts:163-170`.

### Step 13 — `drone-gateway/README.md` (owner: coder)

File: `drone-gateway/README.md`

Replace the example line 86 with this text:

```jsonc
  "coordinatorUrl": "https://127.0.0.1:3456", // coordinator swarm port; see below
```

Add these sentences directly under the code block:

```
Use the coordinator's swarm port for `coordinatorUrl`: 3456 by default, with the
`https://` scheme. That is the same port a beacon uses. The gateway presents an
mTLS client certificate on it and needs no shared secret.

The gateway must hold a pinned copy of the coordinator certificate. An HTTPS
request with no pin is refused. Run the gateway once with
`--pre-approval-token-path <token-file>` to create the pin. Do this on every host,
including the coordinator host.
```

### Step 14 — `docs/agents/bootstrap-plugin.md` (owner: coder)

File: `docs/agents/bootstrap-plugin.md`

Replace line 21 with:

```
- `knowledge/` — 9 reference items.
```

### Step 15 — `docs/agents/dynamic-plugin-enabling.md` (owner: coder)

File: `docs/agents/dynamic-plugin-enabling.md`

Replace line 3 with this text:

```
The plugin engine supports `enablePlugin(pluginId)` — dynamically enabling and
registering a plugin mid-session. The engine calls it internally. No tool and no
slash command exposes it, so an agent cannot enable a plugin in the running
session. The bootstrap plugin no longer uses it; the bootstrap setup workflows
were deleted (ADR 294).
```

### Step 16 — `docs/adr/294-bootstrap-kb-and-playbooks.md` (owner: coder)

File: `docs/adr/294-bootstrap-kb-and-playbooks.md`

Add one sentence to decision D3, directly after "There are 8 references, 7 playbooks, and 2 templates." Use this text:

```
(Note, added 2026-12-11: this count is a record of the decision. The manifest
now holds 9 references, because `native-dependencies` was added later. Treat
`content/manifest.json` as the source of truth for the item list and the
counts.)
```

Do not change any other part of the ADR.

### Step 17 — Playbook availability gate (owner: tester)

File: `drone-agent/test/plugins/bootstrap/playbook-tools.test.ts`

Replace the single test with a gate that checks availability, not only registration. Keep the `CONTENT_DIR` constant and the `playbookBodies()` helper. Use this code as the model:

```ts
import { builtInPlugins } from '../../../src/plugins/index.js';

const TOOL_TOKEN = /\b([a-z][a-z0-9-]*)__([a-z][a-z0-9_]*)\b/g;

/** The plugin that hosts the playbook is always reachable while reading it. */
const HOST_PLUGIN = 'bootstrap';

const pluginById = new Map(
  builtInPlugins.map(plugin => [plugin.metadata.id, plugin])
);

function isAlwaysAvailable(pluginId: string): boolean {
  if (pluginId === HOST_PLUGIN) return true;
  const plugin = pluginById.get(pluginId);
  return Boolean(plugin?.metadata.defaultEnabled || plugin?.metadata.required);
}

/** Every `--plugin <id>` name the playbook tells the reader to add. */
function namedPlugins(body: string): Set<string> {
  const names = new Set<string>();
  for (const match of body.matchAll(/--plugin[=\s]+(\S+)/g)) {
    for (const name of match[1].split(',')) {
      const trimmed = name.replace(/[^-a-z0-9]/g, '');
      if (trimmed.length > 0) names.add(trimmed);
    }
  }
  return names;
}

describe('playbook tool availability', () => {
  it('names every opt-in plugin that owns a tool the playbook uses', async () => {
    const playbooks = await playbookBodies();
    expect(playbooks.length).toBe(7);

    const unavailabile: string[] = [];
    for (const playbook of playbooks) {
      const named = namedPlugins(playbook.body);
      for (const match of playbook.body.matchAll(TOOL_TOKEN)) {
        const pluginId = match[1];
        if (isAlwaysAvailable(pluginId)) continue;
        if (named.has(pluginId)) continue;
        unavailabile.push(
          `${playbook.id}: ${match[0]} needs --plugin ${pluginId}`
        );
      }
    }
    expect(unavailabile).toEqual([]);
  });

  it('keeps every tool token resolvable after its plugin is enabled', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = {
      bootstrap: true,
      file: true,
      exec: true,
      cron: true,
      config: true,
    };
    const engine = createTestEngine({
      plugins: [
        bootstrapPlugin,
        filePlugin,
        execPlugin,
        cronPlugin,
        configPlugin,
      ],
      config,
      logger: silentLogger(),
    });
    await engine.initialize();

    const playbooks = await playbookBodies();
    const missing: string[] = [];
    for (const playbook of playbooks) {
      for (const token of playbook.body.match(TOOL_TOKEN) ?? []) {
        if (!engine.getTool(token)) missing.push(`${playbook.id}: ${token}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
```

Note: keep the second test as the registration check it always was. The first test is the new gate.

### Step 18 — Content truth gate (owner: tester)

New file: `drone-agent/test/plugins/bootstrap/content-truth.test.ts`

This test stops a retired command or a retired flag from coming back. Use this code as the model:

```ts
/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTENT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../src/plugins/bootstrap/content'
);

const RETIRED = [
  {
    pattern: /--confirm-coordinator-fingerprint/,
    reason: 'drone-beacon has no such flag; use a pre-approval token',
  },
  {
    pattern: /--swarm\.[a-z]+/,
    reason:
      'the swarm plugin reads no namespaced flags; use --beacon-host/--beacon-port',
  },
  {
    pattern: /trust-coordinator/,
    reason: 'the /trust-coordinator slash command is retired',
  },
];

async function allContentFiles(): Promise<string[]> {
  const raw = await readFile(path.join(CONTENT_DIR, 'manifest.json'), 'utf-8');
  const parsed = JSON.parse(raw) as { items: Array<{ file: string }> };
  return parsed.items.map(item => item.file);
}

describe('bootstrap content truth', () => {
  it('contains no retired command or flag', async () => {
    const files = await allContentFiles();
    const hits: string[] = [];
    for (const file of files) {
      const body = await readFile(path.join(CONTENT_DIR, file), 'utf-8');
      for (const retired of RETIRED) {
        if (retired.pattern.test(body)) {
          hits.push(`${file}: ${retired.pattern} — ${retired.reason}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('names the persona plugin wherever it tells the reader to enable swarm', async () => {
    const files = await allContentFiles();
    const hits: string[] = [];
    for (const file of files) {
      const body = await readFile(path.join(CONTENT_DIR, file), 'utf-8');
      if (!/--plugin swarm/.test(body)) continue;
      if (!namedPluginsInclude(body, 'persona')) {
        hits.push(`${file}: --plugin swarm without --plugin persona`);
      }
    }
    expect(hits).toEqual([]);
  });
});
```

Write the helper `namedPluginsInclude(body, id)` in this file. It must scan for `--plugin <name>` and for comma-separated lists, and return true when `id` is present. Do not import it from the other test file. Two small helpers are acceptable here; if you prefer, extract one shared helper into `drone-agent/test/plugins/bootstrap/helpers.ts` and use it from both files. Choose the shared helper.

### Step 19 — Review (owner: reviewer)

Give the diff to a `review` agent. Ask for these checks:

- Does any changed sentence claim a behaviour that no code provides?
- Does every changed command match a flag that the target program parses?
- Is any content item now inconsistent with another item?

### Step 20 — Validation (owner: coder)

Run all of these from the repository root. All must pass.

```
pnpm -r run build
pnpm typecheck
pnpm lint
pnpm test
```

Then run the two gates alone and confirm that they bite:

1. Add `--confirm-coordinator-fingerprint` to a scratch copy of `knowledge/swarm.md`. Run `npx vitest run drone-agent/test/plugins/bootstrap/content-truth.test.ts`. Confirm that it fails. Remove the line.
2. Remove `--plugin file` from `playbooks/memory-ingest.md`. Run `npx vitest run drone-agent/test/plugins/bootstrap/playbook-tools.test.ts`. Confirm that it fails. Put the text back.

A gate that passes on a broken input proves nothing. Do these two checks.

## Dependencies and order

| Step  | Depends on | Note                                                          |
| ----- | ---------- | ------------------------------------------------------------- |
| 1-11  | nothing    | Content edits. Any order.                                     |
| 12    | 1-11       | Same theme as steps 6-9.                                      |
| 13    | 10         | Same subject as the gateway playbook.                         |
| 14-16 | nothing    | Contributor docs.                                             |
| 17    | 11         | The gate needs the prerequisites to exist first, or it fails. |
| 18    | 1-11       | Same reason.                                                  |
| 19    | 1-18       |                                                               |
| 20    | 19         |                                                               |

Recommended commit split:

1. Steps 1-11: one commit, "fix: correct bootstrap content against current code".
2. Steps 12-16: one commit, "docs: correct beacon, gateway and contributor docs".
3. Steps 17-18: one commit, "test: gate bootstrap content against retired flags and unavailable tools".

Per `AGENTS.md`: this project checks in `.drone-agent` memories, so add the plan memories to the same commit series. Do not commit them to `main`.

## Validation criteria

The work is done only when all of these are true.

1. `pnpm -r run build` exits 0.
2. `pnpm typecheck` exits 0.
3. `pnpm lint` exits 0. Prettier may reformat the changed files. Read the files again after the lint run.
4. `pnpm test` passes.
5. LSP shows no diagnostics on every changed file.
6. `grep -rn -- '--confirm-coordinator-fingerprint' drone-agent/src/plugins/bootstrap/content` returns nothing.
7. `grep -rn -- '--swarm.beacon-url' drone-agent/src/plugins/bootstrap/content` returns nothing.
8. `grep -rn -- 'swarm.beacon-url' drone-agent/src/plugins/bootstrap/content` returns nothing.
9. `knowledge/plugins.md` holds the sentence "`search`, `file`, and a few data plugins are opt-in" exactly **one** time. Check it with `grep -c 'a few data plugins are opt-in' drone-agent/src/plugins/bootstrap/content/knowledge/plugins.md`. The output must be `1`.
10. `drone-agent/test/plugins/bootstrap/content-manifest.test.ts` still passes and asserts 18 items.
11. A deliberate break makes each new gate fail. Prove both, as described in step 20.
12. `drone-beacon/README.md` lists no flag that `drone-beacon/src/index.ts` does not parse. Read the README table and the parse chain side by side.
13. `drone-gateway/README.md` names port 3456 with the `https://` scheme as the `coordinatorUrl` value, and names 8080 for no purpose other than the coordinator web UI.
14. Every playbook's "What you need" section names the opt-in plugins that the playbook's own tool calls require.

## Related

- `plan-seed-bootstrap-kb-expansions` — the follow-up work: new knowledge base items.
- `plan-seed-plugin-enable-tool` — the follow-up work: a real tool to enable a plugin.
- ADR 294 — the bootstrap plugin as a knowledge base and playbooks.
- ADR 257 — the older loopback-only extension transport over the coordinator web port. Still live, but it is not the gateway's route to a remote coordinator.
- ADR 256 — the gateway as a swarm extension.
- ADR 258 — pre-approval tokens.
- ADR 316 — client TLS pinning via `ca`.
- ADR 317 — the swarm CA and certificate enrollment.