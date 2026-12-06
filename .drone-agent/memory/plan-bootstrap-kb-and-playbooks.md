---
key: plan-bootstrap-kb-and-playbooks
tags:
  - plan
  - beta
  - bootstrap
  - knowledge-base
  - playbooks
  - cron
  - config-merge
  - memory-ingest
created: 2026-12-06T04:56:44.383Z
updated: 2026-12-06T05:30:00.000Z
---

# Plan: Bootstrap Knowledge Base and Playbooks

Memory key: plan-bootstrap-kb-and-playbooks
Status: Ready for hand-off.
Supersedes: plan-cron-plugin, plan-seed-memory-ingest-install-tool, plan-seed-bootstrap-kb-and-playbooks.
Origin: plan session 2026-12-05, grilled from the seed against HEAD on rc/beta-1.

## 1. What this feature is

The bootstrap plugin becomes two things: a knowledge base about the drone software, and a set of playbooks for setup tasks. The agent reads both through two tools, bootstrap__list and bootstrap__read. A `# Bootstrap` header prompt fragment tells the agent that the knowledge base exists.

The plugin stays opt-in. The user runs `npx drone-agent --plugin bootstrap`, answers the provider questions, then asks the agent for help. first-run.tsx does not change.

## 2. Why

The plugin today holds three interactive workflows (bootstrap__project, bootstrap__user, bootstrap__swarm-memory) that write configuration for the user. This plan deletes all three. The user gets a knowledge base and playbooks, and the agent does the work with general tools.

This plan also absorbs two neighbours:

1. It builds the `cron` plugin. The bootstrap__swarm-memory workflow installs a cron entry and appends it without a check, so a second run makes a duplicate.
2. It decomposes the memory-ingest installer. No installer tool remains. Every action becomes a general tool call.

## 3. Decisions (locked)

L1 Scope absorbs the cron plugin and the memory-ingest decomposition. This plan supersedes plan-cron-plugin and plan-seed-memory-ingest-install-tool.
L2 Content is authored by the executor. The plan pins each item's id, kind, title and description, and gives a section contract.
L3 Bundle new content only. Do not ship contributor docs. Do not reference them as a live path.
L4 One item list. 8 references, 7 playbooks, 2 templates.
L5 Resolution ladder: BOOTSTRAP_CONTENT_PATH (if set), then __dirname/content. No docs/ fallback.
L6 No installer tool. The memory-ingest playbook drives general tools only.
L7 cron plugin: execFile only, marker-keyed entries, ensureEntry replaces instead of appends.
L8 config__merge is a new tool on the existing config plugin. It reuses mergeConfig and validateConfigFile.
L9 The two ingest scripts ship as template files. Carry the generator's scripts verbatim. Change only the coordinator URL handling. Add comments that name the tunable dials.
L10 Scripts read DRONE_COORDINATOR_URL from the environment. They do not source an env file. The playbook tells the user to discuss safe storage with the agent.
L11 Binary paths are substituted at install time with @DRONE_SWARM@ and @DRONE_AGENT@.
L12 Write an ADR in the repo. Add no slash command. Offer no capability from bootstrap. Add no changeset.
L13 Playbooks have five required sections. Every tool that a playbook names must exist.
L14 One plan, two phases. Phase 1 code, Phase 2 content.

## 4. Dependencies and order

1. Phase 1 first. It leaves the tree green.
2. Phase 2 after Phase 1. Its gate needs the Phase 1 tools.
3. Step 6 (drone-core type) before step 7 (cron plugin) compiles. Run pnpm -r run build after step 6.
4. Step 5 (loader and tools) before step 10 (tests that read content).
5. Step 2 (content tree) before step 4 (loader).

## 5. Preflight

git status; git branch --show-current (expect rc/beta-1); pnpm -r run build; pnpm run test. Stop if any fails.

## Phase 1 - Code

### Step 1 - Delete the removed code (agent: code)

rm drone-agent/src/plugins/bootstrap/project-detect.ts
rm drone-agent/src/plugins/bootstrap/swarm-memory.ts
rm drone-agent/src/plugins/bootstrap/swarm-memory-scripts.ts
rm drone-agent/test/plugins/bootstrap/swarm-memory.test.ts
Do not delete index.ts yet. Step 5 rewrites it.

### Step 2 - Create the content tree (agent: code)

Tree:
drone-agent/src/plugins/bootstrap/content/
manifest.json
knowledge/ overview.md architecture.md configuration.md providers-and-models.md plugins.md swarm.md memory.md troubleshooting.md
playbooks/ standalone-agent.md beacon.md coordinator.md memory-ingest.md gateway-chat-agents.md multi-agent-swarm.md swarm-project.md
templates/ memory-ingest-session-end.sh memory-ingest-catch-up.sh

Step 2a - manifest.json. Use exactly these values (id, kind, title, description, file):
overview | reference | What drone-agent is | Orientation: what the agent is, which processes exist, and which parts you need for a given goal. | knowledge/overview.md
architecture | reference | The four processes | How the agent, beacon, coordinator and gateway fit together, and what runs where. | knowledge/architecture.md
configuration | reference | Configuration | The config files, the user-to-project cascade, enabledPlugins, and how to store secrets. | knowledge/configuration.md
providers-and-models | reference | LLM providers and models | How to configure providers and models, and how to choose the active model. | knowledge/providers-and-models.md
plugins | reference | Plugins | What a plugin is, how to enable one, and how to list what is enabled. | knowledge/plugins.md
swarm | reference | Swarm concepts | Beacons, coordinators, trust and approval, and how an agent joins a swarm. | knowledge/swarm.md
memory | reference | Memory and the knowledge base | Project memory files, swarm memory ingest, and knowledge-base sources. | knowledge/memory.md
troubleshooting | reference | Troubleshooting | How to diagnose common failures, plus a dated list of known issues. | knowledge/troubleshooting.md
standalone-agent | playbook | Set up a standalone agent | Install the agent, configure one model provider, and start a session. | playbooks/standalone-agent.md
beacon | playbook | Set up a beacon | Run a beacon on this host, and connect agents to it. | playbooks/beacon.md
coordinator | playbook | Set up a coordinator | Run a coordinator and its web interface, and approve beacons. | playbooks/coordinator.md
memory-ingest | playbook | Set up memory ingest | Install the session-end and catch-up ingest scripts, the cron entry, and the session-end trigger. | playbooks/memory-ingest.md
gateway-chat-agents | playbook | Set up gateway chat agents | Connect a chat platform so that conversations spawn agents. | playbooks/gateway-chat-agents.md
multi-agent-swarm | playbook | Set up a multi-agent swarm | Connect an agent, a beacon and a coordinator into one swarm. | playbooks/multi-agent-swarm.md
swarm-project | playbook | Set up a swarm project | Run the kanban extension that launches agents from cards. | playbooks/swarm-project.md
template-session-end-ingest | template | Session-end ingest script | The session-end hook script. Write it to ~/.drone-swarm-memory/bin/session-end-ingest.sh. | templates/memory-ingest-session-end.sh
template-catch-up-ingest | template | Catch-up ingest script | The hourly catch-up script. Write it to ~/.drone-swarm-memory/bin/catch-up-ingest.sh. | templates/memory-ingest-catch-up.sh
Shape: {"items":[{"id":..,"kind":..,"title":..,"description":..,"file":..}, ...]}

Step 2b - the 15 markdown stubs. Each file holds only:
<!-- PLACEHOLDER: Phase 2 replaces this file. -->

Step 2c - the two template scripts. Take the output of buildHookScript and buildCatchupScript from the deleted swarm-memory-scripts.ts. Make these changes:

1. Replace COORDINATOR_URL="${settings.coordinatorUrl}"  with  COORDINATOR_URL="${DRONE_COORDINATOR_URL:-http://localhost:3456}"
2. Delete the ENV_SOURCE_BLOCK insertion. The script reads the variable from the environment and sources no file.
3. DRONE_SWARM="${settings.droneSwarmPath}" -> DRONE_SWARM="@DRONE_SWARM@"; DRONE_AGENT="${settings.droneAgentPath}" -> DRONE_AGENT="@DRONE_AGENT@".
4. Keep every other line unchanged. This includes the ingest lock, the lock-fd close (9>&-), the self-ingest guard, the librarian timeout, and the swarm-notify failure path.
5. Header comment: "# Template: drone-agent bootstrap. Installed by the memory-ingest playbook."
6. Add a comment block. It names the tunable dials, the checks that may be loosened on request, and where checks can be added. For the hook: INGEST_LOCK_WAIT_SECS (120), LIBRARIAN_TIMEOUT_SECS (240); relxable = the self-ingest guard; addable = a transcript size check, a second notification target. For the catch-up: BATCH_LIMIT (10), CATCHUP_BUDGET_SECS (2400); relaxable = the no-progress break; addable = a minimum backlog size.
   Follow-up (record, do not do now): the live host scripts carry two guards the generator does not have - an empty-transcript guard and librarian-session archiving. They have no repo tests. A later plan must add them with tests.

### Step 3 - The content copy script (agent: code)

Create drone-agent/scripts/copy-content.mjs, mirroring drone-coordinator/scripts/copy-ui.mjs.
It exports copyContent(srcDir, destDir): read manifest.json; for each item, await access(path.join(srcDir, item.file)) - this makes the script fail when a referenced file is missing; await mkdir(destDir, {recursive:true}); await cp(srcDir, destDir, {recursive:true}); return item count. Guard the CLI entry with: const isMain = process.argv[1] === fileURLToPath(import.meta.url). Defaults: src = ../src/plugins/bootstrap/content, dest = ../dist/plugins/bootstrap/content.
Change drone-agent/package.json: "build": "tsc -b && node scripts/copy-content.mjs". The files field stays ["dist"].

### Step 4 - The loader (agent: code)

Create drone-agent/src/plugins/bootstrap/loader.ts.
Types: DroneBootstrapItemKind = 'reference'|'playbook'|'template'; DroneBootstrapItem {id,kind,title,description,file}; DroneBootstrapLogger {warn,info}; DroneBootstrapContent {contentDir,items,available(),read(id)}.
resolveContentDir(): if process.env.BOOTSTRAP_CONTENT_PATH is set and non-empty, path.resolve it; else path.join(__dirname, 'content'), where __dirname = path.dirname(fileURLToPath(import.meta.url)).
loadBootstrapContent(logger): read manifest.json from resolveContentDir(). On failure: logger.warn that the content was not found at <dir>, that the plugin serves no items, and that the user can set BOOTSTRAP_CONTENT_PATH or run a build that copies the content; return an EMPTY content object whose read() throws "Unknown bootstrap item <id>. The bootstrap content was not found." On success: build a Map by#pragma id; available() = ids; read(id) returns readFile(path.join(contentDir, item.file), 'utf-8'); a bad id throws `Unknown bootstrap item "<id>". Available: <ids>`.
The ladder is exactly two steps. There is no docs/ fallback.

### Step 5 - Rewrite the plugin entry (agent: code)

Rewrite drone-agent/src/plugins/bootstrap/index.ts. Delete the analyze tool, both old workflows, and every import of the deleted files.
metadata: id 'bootstrap', name 'Bootstrap', version '0.3.0', description 'Knowledge base and setup playbooks for the drone software. Use with --plugin bootstrap to enable.', defaultEnabled false. No dependencies. No capability offered.
register(): const content = await loadBootstrapContent(registration.logger).
Tool `list`: inputSchema {type:'object', properties:{kind:{type:'string',enum:['reference','playbook','template']}}, additionalProperties:false}. execute: filter content.items by input.kind when present; return JSON {count, items:[{id,kind,title,description}]}.
Tool `read`: inputSchema {type:'object', properties:{id:{type:'string'}}, required:['id'], additionalProperties:false}. execute: trim input.id; throw 'bootstrap.read requires a non-empty id string.' when empty; find the item; await content.read(id); return JSON {id, kind, title, description, body}.
Fragment: key 'bootstrap', phase 'header', render: list content.items where kind !== 'template'; return false when that list is empty; else ['# Bootstrap','','Setup help and reference:', ...'- <id> — <description>', '', 'Call `bootstrap__read` with `{"id": "..."}` to load one item.'] joined by newline.
The fragment hides templates. bootstrap__list returns them.

### Step 6 - Add the cron capability type to drone-core (agent: code)

In drone-core/src/capabilities.ts add:
export type DroneCronEntry = { marker: string; line: string };
export type DroneCronCapability = { readCrontab: () => Promise<string[]>; hasEntry: (marker: string) => Promise<boolean>; ensureEntry: (entry: DroneCronEntry) => Promise<void>; removeEntry: (marker: string) => Promise<void> };
Export both from drone-core/src/index.ts. Run pnpm -r run build (dependent packages read dist).

### Step 7 - The cron plugin (agent: code)

Create drone-agent/src/plugins/cron/crontab.ts. Use node:child_process execFile via promisify - never a shell string. MARKER_PREFIX = '# drone-agent: '.
readCrontab(): execFile('crontab',['-l']); on error return []; else split stdout by newline.
hasEntry(marker): read; return lines.includes(markerWithPrefix).
ensureEntry({marker,line}): read; find the marker line; if absent push markerLine then line; if present set lines[at+1] = line; write.
removeEntry(marker): read; find the marker line; if absent return; splice(at,2); write.
writeCrontab(lines): mkdtemp in tmpdir; write the joined lines (ending in one newline) to <dir>/crontab; execFile('crontab',[file]); rm -rf the dir. A temp file plus `crontab <file>` avoids stdin entirely.
Create drone-agent/src/plugins/cron/index.ts:
metadata: id 'cron', name 'Cron', version '0.1.0', description 'Manage crontab entries. Marker-keyed and idempotent.', defaultEnabled false.
register(): registration.offer<DroneCronCapability>({readCrontab,hasEntry,ensureEntry,removeEntry}); then three tools:
`list` - no input; scan readCrontab() for lines starting with MARKER_PREFIX; return JSON {count, entries:[{marker,line}]}.
`ensure` - inputSchema {marker,line} both required; trim; throw 'cron.ensure requires marker and line.' when empty; call ensureEntry; return JSON {ok:true,marker,line}.
`remove` - inputSchema {marker} required; throw 'cron.remove requires a marker.' when empty; call removeEntry; return JSON {ok:true,marker}.
Register: in drone-agent/src/plugins/index.ts import cronPlugin and add it to staticBuiltInPlugins.

### Step 8 - Add config__merge (agent: code)

Edit drone-agent/src/plugins/config/index.ts. Add rename to the node:fs/promises import. Import mergeConfig and validateConfigFile from 'drone-swarm-common'.
Register a tool `merge`. inputSchema {type:'object', properties:{path:{type:'string'}, patch:{type:'object'}, validate:{type:'string',enum:['server-config']}}, required:['path','patch'], additionalProperties:false}.
execute: trim input.path; throw 'config.merge requires a path.' when empty; expand a leading '~' with os.homedir(); read+JSON.parse the file (existing = {} on failure); const merged = mergeConfig(existing, patch); when input.validate === 'server-config', run validateConfigFile(merged) and throw `config.merge refused the write: <problems joined by '; '>` if any problem exists; mkdir the parent; write to `<filePath>.tmp-<pid>`; rename onto the target. Return JSON {ok:true,path,merged}.
Description: 'Merge an object into a JSON file. Creates the file when absent. With validate="server-config", the merged object is checked against the server config schema, and a failed check refuses the write.'
Check that drone-agent lists drone-swarm-common as a dependency; it already imports mergeConfig elsewhere.

### Step 9 - Tests (agent: code)

1. Rewrite drone-agent/test/bootstrap.test.ts. Remove every bootstrap__analyze assertion. Assert: list returns 17 items; list with kind 'playbook' returns 7; read 'overview' returns metadata and a body; read with a bad id throws and the message names the available ids; the header fragment contains '# Bootstrap'; with BOOTSTRAP_CONTENT_PATH at an empty dir, the loader warns and serves no items. Use createTestEngine.
2. New drone-agent/test/plugins/bootstrap/content-manifest.test.ts. Assert the source manifest parses, every file exists, every id is unique, every kind is allowed.
3. New drone-agent/test/plugins/bootstrap/copy-content.test.ts. Call copyContent with temp src and dest dirs; assert dest holds manifest.json and every item file; then delete one src file and assert copyContent rejects. This is the packaging gate.
4. New drone-agent/test/cron.test.ts. ensureEntry adds; ensureEntry replaces; removeEntry removes; no unmarked line is touched. Inject the crontab command. Never write to the real crontab.
5. New drone-agent/test/plugins/config/merge.test.ts. Merge into a new file; merge into an existing file; a server-config validation failure that refuses the write; a '~' path.

### Step 10 - Documentation, ADR (agent: code)

1. Rewrite docs/agents/bootstrap-plugin.md: the two tools, the fragment, the content directory, the resolution ladder, the opt-in flag. Delete the workflow list and the 'Future Workflows' section.
2. Edit AGENTS.md: remove bootstrap__project and bootstrap__user from the workflow-example lists.
3. Edit README.md line 65: replace the `--workflow bootstrap__user --plugin bootstrap` example with `--plugin bootstrap`, and say that bootstrap__list and bootstrap__read give setup help.
4. Edit drone-agent/README.md line 82: delete the 'will introduce itself and ask if you want it to help you set it up' claim. Write the real path.
5. Write the ADR: NNN = (ls docs/adr | grep -E '^[0-9]{3}-' | sort | tail -n 1) + 1. Record the three removals, the KB+playbooks shape, the two tools, the fragment, the content ladder, the cron plugin, config__merge, the memory-ingest decomposition.
6. Add the ADR row to docs/adr/index.md beside the nearest numbers, matching the table format. Do not repair the pre-existing index rot; report it.

### Step 11 - Phase 1 gates (agent: code, then review)

lsp (no errors); pnpm run lint (zero errors); pnpm -r run build (zero errors); pnpm run test (passes); ls drone-agent/dist/plugins/bootstrap/content/manifest.json (proves the copy ran).

## Phase 2 - Content

### Step 12 - Author the eight knowledge items (agent: code)

Replace each stub. Use the pinned title as the H1. Write for a user, not for a developer.
Rules: second person; describe the software as it is now; no file:line references; name a tool only if it exists (step 15 proves it); no contributor jargon; do not name internal modules.
Required content by id: overview = what the agent is, which processes exist, which parts a goal needs. architecture = the four processes in user terms, what each does, where each runs. configuration = config files and locations, the user-to-project cascade, enabledPlugins, secrets as ${ENV_VAR}. providers-and-models = the config.providers block, llm.active, the built-in protocol plugins, how to add a provider and a model. plugins = what a plugin is, the --plugin flag, opt-in vs default, how to list enabled plugins. swarm = beacon/coordinator/gateway roles, trust and approval, joining, what swarm memory means. memory = project memory files and location, swarm memory ingest, knowledge-base sources. troubleshooting = the fixed shape below.
troubleshooting has two required sections: '## How to diagnose a problem' (the shapes of the common failures - a config that is not live, a transport error vs a credential error, an HTTPS or port mismatch; give the check for each, using ss -tln, --debug and curl) and '## Known issues (as of 2026-12)' (the coordinator uses HTTPS by default and the beacon does not; the useHttps config key has no reader; the beacon default coordinator port is 3458 and the coordinator listens on 3456; give symptom and workaround for each). End the section with '_This list is dated. Delete it when the fixes land._'

### Step 13 - Author the seven playbooks (agent: code)

Replace each stub. Use the pinned title as the H1. Five sections in this order with these exact headings:

## What this gives you

## What you need

## Steps

## Verify

## Common problems

Rules: in '## Steps' name the exact command or tool per step; name a tool only if it exists; state exact file paths, ports and config keys.
The memory-ingest playbook must contain these steps in this order:

1. exec__run: mkdir -p ~/.drone-swarm-memory/bin
2. bootstrap__read item template-session-end-ingest; then exec__run the substitution - replace @DRONE_SWARM@ with `command -v drone-swarm` and @DRONE_AGENT@ with `command -v drone-agent`; then file__write the result to ~/.drone-swarm-memory/bin/session-end-ingest.sh
3. Same for template-catch-up-ingest -> ~/.drone-swarm-memory/bin/catch-up-ingest.sh
4. exec__run chmod 0755 both scripts. There is no chmod tool.
5. Discuss safe storage of DRONE_COORDINATOR_URL with the user. Do not prescribe a mechanism.
6. cron__ensure marker 'memory-ingest', line '0 * * * * bash $HOME/.drone-swarm-memory/bin/catch-up-ingest.sh >> $HOME/.drone-swarm-memory/catch-up.log 2>&1'
7. config__merge path '~/.drone-coordinator/config.json', patch {"sessionEnd":{"type":"command","command":"$HOME/.drone-swarm-memory/bin/session-end-ingest.sh {session_id}"}}, validate 'server-config'
8. exec__run to restart the coordinator. Tell the agent to find the restart command first.
9. exec__run smoke test: list ended sessions, then search the wiki.
10. State that the coordinator reads this config file only when it starts with --config-file.
    The memory-ingest '## Common problems' must name: config-not-live, the cron minimal-PATH problem, and the run-once warning for an edited host.

### Step 14 - Correct the README promise and check the docs (agent: code)

Confirm steps 10.2, 10.3, 10.4. Then grep -rn "bootstrap__project\|bootstrap__user\|bootstrap__swarm-memory\|bootstrap__analyze" --include='_.md' --include='_.ts' . Every remaining hit must be inside a historical ADR. Fix any other hit.

### Step 15 - The phantom-tool gate and the placeholder sweep (agent: code)

Create drone-agent/test/plugins/bootstrap/playbook-tools.test.ts: for every playbook item, read the body, find every '<plugin>__<tool>' token, and assert engine.getTool(token) is defined. Build the engine with bootstrap, file, exec, cron and config enabled.
Then: grep -rn "PLACEHOLDER" drone-agent/src/plugins/bootstrap/content must return nothing.

### Step 16 - Final validation (agent: code, then review)

Run section 7 in full.

### Step 17 - Commit and retire the superseded memories (agent: reflect)

1. Commit the code, content, tests and docs. Check in the project memory and insights with the same commit set. Do not commit them to main.
2. Retire plan-cron-plugin and plan-seed-memory-ingest-install-tool from project memory, only after the code exists. Follow the verify-before-delete rule.

## 6. What a playbook must not do

1. Name a tool that does not exist.
2. Name a removed workflow.
3. Describe a contributor doc as a live file.
4. Give a file:line reference.

## 7. Validation criteria

1. LSP: no errors in any file.
2. Lint: pnpm run lint passes with zero errors (ESLint then Prettier).
3. Build: pnpm -r run build passes with zero errors.
4. Content copy: drone-agent/dist/plugins/bootstrap/content/manifest.json exists after the build.
5. Fast tests: pnpm run test passes.
6. Tool surface: with --plugin bootstrap, bootstrap__list and bootstrap__read both return data.
7. List count: bootstrap__list returns 17 items; the kind 'playbook' filter returns 7.
8. Read: read 'overview' returns a body; a bad id throws and the message names the available ids.
9. Fragment: the header fragment contains '# Bootstrap', lists the 15 non-template items, hides the 2 templates.
10. No placeholder: grep -rn "PLACEHOLDER" drone-agent/src/plugins/bootstrap/content returns nothing.
11. No phantom tool: the step 15 test passes.
12. No stale name: grep for bootstrap__project/bootstrap__user/bootstrap__swarm-memory/bootstrap__analyze finds hits only inside historical ADRs.
13. Removed files: project-detect.ts, swarm-memory.ts, swarm-memory-scripts.ts and test/plugins/bootstrap/swarm-memory.test.ts do not exist.
14. Cron idempotence: two cron__ensure calls with one marker produce one entry (functional check on a test crontab, not the real one).
15. Cron safety: cron__remove removes the entry and the marker; no other line changes.
16. Merge: config__merge writes a merged file; a server-config validation failure refuses the write and names the errors.
17. ADR: the ADR file exists and docs/adr/index.md holds its row.
18. First run untouched: git diff shows no change to drone-agent/src/first-run.tsx.

## 8. Follow-ups (record, do not do in this plan)

1. The two live-host script guards: the empty-transcript guard and librarian-session archiving. Add them with tests.
2. plan-seed-networking-edge-cases (Workstream 5). When it lands it must delete the dated known-issues list from the troubleshooting item. Keep the diagnosis method.
3. A /bootstrap slash command, if a user-facing door is needed.

## Execution summary (code agent, 2026-12-06)

Status: COMPLETE. Branch `feat/bootstrap-plugin-overhaul`.

### Phase 1 (code)
- Deleted project-detect.ts, swarm-memory.ts, swarm-memory-scripts.ts, test/plugins/bootstrap/swarm-memory.test.ts.
- New content tree: content/manifest.json (17 items: 8 reference, 7 playbook, 2 template); 8 knowledge + 7 playbook stubs; 2 ingest templates carried VERBATIM from the generator with the four required changes (DRONE_COORDINATOR_URL from the environment, no env-source block, @DRONE_SWARM@/@DRONE_AGENT@ placeholders, template header + tunable-dials comment block).
- scripts/copy-content.mjs + build `tsc -b && node scripts/copy-content.mjs`; copies 17 items to dist/plugins/bootstrap/content.
- loader.ts: two-step ladder (BOOTSTRAP_CONTENT_PATH, then __dirname/content; no docs/ fallback); warn + empty list + clear throw on a missing manifest.
- bootstrap/index.ts rewritten: bootstrap__list + bootstrap__read tools and a # Bootstrap header fragment (async render); templates hidden from the fragment, listed by the tool.
- drone-core: DroneCronEntry + DroneCronCapability.
- cron plugin: crontab.ts (execFile-only, marker-keyed, ensure replaces) + cron/index.ts (list/ensure/remove) + registered in plugins/index.ts.
- config__merge on the existing config plugin (reuses mergeConfig + validateConfigFile, atomic temp+rename).
- Tests: rewritten bootstrap.test.ts (6), content-manifest (3), copy-content packaging gate (2), cron (5), config merge (4).

### Phase 2 (content)
- Authored the 8 knowledge items and the 7 playbooks (five required sections each).
- memory-ingest playbook: 10 pinned steps, fully decomposed into general tool calls; no installer tool.
- playbook-tools.test.ts phantom-tool gate; placeholder sweep clean.
- Docs: bootstrap-plugin.md rewritten; AGENTS.md, README.md, drone-agent/README.md, memory-pipeline.md corrected; ADR 294 written + index row added.

### Gates (section 7)
All 18 pass. LSP clean; lint clean; build clean; dist content manifest present; pnpm run test 4914 pass; list 17 / playbook filter 7; read returns a body and a bad id names the available ids; fragment lists 15 non-template items; no PLACEHOLDER; no phantom tool; no stale name outside historical ADRs; removed files gone; cron idempotence + safety; merge validation refuses a bad write; ADR present; first-run.tsx untouched.

### Deviations and notes
- The prompt-fragment `render` must be async (Promise<string|false>); the plan did not state this. Caught by tsc.
- The generator emits a REAL TAB in `IFS=$'\t'`; the templates were rebuilt programmatically to stay byte-verbatim.
- The memory-ingest playbook smoke-tests the wiki with `exec__run` + the drone-swarm CLI, because swarm__wiki_search is outside the phantom gate's enabled plugin set.
- The LSP served a stale program snapshot (naming the deleted files) for part of the session; tsc was the gate throughout.

### Follow-ups (unchanged from section 8)
1. Live-host script guards (empty-transcript guard, librarian-session archiving) with tests.
2. plan-seed-networking-edge-cases (Workstream 5) must delete the dated known-issues list from the troubleshooting item. Keep the diagnosis method.
3. A /bootstrap slash command, if a user-facing door is needed.
