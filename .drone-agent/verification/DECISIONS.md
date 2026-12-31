# Decisions — fix scope for the 18 verified defects

**Recorded:** 2026-12-31
**Source:** grilling session after the 18-defect verification (records in this directory).
**Pinned verification commit:** `973128c0e8a4b7b24897cbeb69305f0f19421619`

The operator made four decisions. Two were open design choices; two were
already settled by an existing ADR and are recorded here as "no code work".

**Naming:** these decisions are `DEC-A` … `DEC-D`, NOT `D1`…`D4`, to avoid
colliding with the defect ids `D1`…`D18` used in the sibling records.

---

## DEC-A — D8 MCP per-server `allowedTools`: ENFORCE at the list seam

**Chosen:** option (a). Filter a server's tools so an allowlisted-out tool never
appears in `runtime__list_tools` and cannot be mounted. The knob then means what
its schema says.

**Rejected:**
- (b) delete the field — defensible, but silently breaks any user who set the
  knob believing it worked.
- (c) enforce at mount only — leaves the tool visible and advertised.

**Why (a):** the field is in the public config schema
(`drone-core/src/config-types.ts:433`, `:472`), and the sibling persona
`allowedTools` **is** enforced at exactly this seam
(`drone-agent/src/runtime/plugin-engine.ts:1122` — `personaCap.getFilteredTools`).
(a) follows the established pattern.

**Facts the fix needs:**
- Today `serverAllowlists.set(...)` (`drone-agent/src/plugins/mcp/index.ts:706`)
  is write-only; `allowedToolSet` feeds only the consumer-less
  `filteredToolCount` (`:713`), which `mcp__server_status` reports — a
  misleading count.
- The register loop registers **every** discovered tool with no allowlist check
  (`docs/agents/mcp-plugin.md` states this is accurate; ADR 240 and ADR 336 both
  record it; wiki `drone-agent-swarm-config-underlay-pipeline-map-2026-12-28`
  hazard 6 was corrected to agree).
- The engine tool-availability disclosure (ADR 252) is the natural place to
  surface a tool that an operator has deliberately made unavailable.
- Do not use `filteredToolCount` as an "available tool count".

---

## DEC-B — D15 `drone-swarm --beacon` dialect: ALIGN to the beacon's real surface

**Chosen:** option (a).
- Point `session list` at the beacon's real route `GET /sessions` (not
  `GET /sync/sessions`).
- Keep `session transcript` (`GET /sessions/:id/transcript`) — it already works.
- Make `log`, `get`, and the four lifecycle verbs (`process`, `processed`,
  `archive`, `restore`) **refuse with a clear message** ("the beacon is a
  read-through; use `--coordinator` for this") instead of emitting a bare 404.

**Rejected:**
- (b) widen the beacon to proxy `log`, `get`, and the lifecycle verbs — this
  would make the beacon proxy **mutations**, contradicting ADR 146's reads-only
  trust model. If ever wanted, it is a new feature needing its own ADR.
- (c) drop `--beacon` for everything but the two reads — more aggressive than
  needed; the operator chose to keep the dialect with an honest boundary.

**Why (a):** ADR 146 (`docs/adr/146-swarm-session-import.md`) is explicit —
"Session reads proxy through the beacon (not the coordinator directly)". The
beacon serves exactly `GET /sessions` and `GET /sessions/:id/transcript`
(`drone-beacon/src/routes/sessions.ts:14,:36`) and is "a pure pass-through".
The lifecycle verbs mutate coordinator state, so they are coordinator operations.

**Facts the fix needs:**
- Only `list`/`log`/`get` switch on `this.target` (`drone-swarm/src/client.ts`);
  `transcript` and the lifecycle verbs use the same path for both targets —
  which is why `transcript` works and the rest do not.
- **Entrypoint trap:** the CLI entrypoint is `bin/drone-swarm`
  (`drone-swarm/package.json`), not `dist/index.js`. `dist/index.js` only
  exports `main()`. Test via the bin target.
- **Pipe trap (for any live test):** `cmd | head; echo $?` reports `head`'s
  status, not the command's — it reads as "success with no output". Redirect to
  files and check them explicitly:
  `cmd > /tmp/out.log 2> /tmp/err.log; echo "EXIT: $?"`.
- The wiki page `drone-swarm-cli-beacon-dialect-stale-vs-coordinator`
  (re-confirmed 2026-12-31 at commit `973128c0`) independently recommends this
  exact fix: refuse the lifecycle verbs with a clear message rather than emit a
  404.

---

## DEC-C — D14 inbound media: NO CODE WORK (by design)

**Chosen:** no code work. Reclassify as by-design and close.

**Why:** ADR 326 (`docs/adr/326-gateway-inbound-image-attachments.md`) is
explicit that this is deliberate:
- **D3** — local spawn mode only; `CoordinatorSpawnBackend.sendMessage` accepts
  the options, warns once per process when images arrive, and drops them (the
  coordinator receive path is not implemented).
- **D11** — `media.enabled` defaults to `false`.
- The **"Enabling the coordinator path now"** option is listed under *Rejected*
  ("the coordinator receive path does not exist; shipping a half-path would be
  worse than a clear, logged deferral").
- The drop is **logged, not silent** (`coordinator-spawn-backend.ts:124`), which
  is the very defect ADR 326 exists to remove.

**If the coordinator image path is ever wanted, it is a new feature** (needs its
own ADR), not a defect fix.

---

## DEC-D — D9 abnormal agent exit (residual a): NO CODE WORK (by design)

**Chosen:** no code work for the residual agent-side self-announce. Reclassify as
by-design and close.

**Why:** ADR 282 (`docs/adr/282-stale-agent-reaping-and-abnormal-exit.md`) **D8**
is explicit: "No global safety net. No `process.on('exit')` and no
`process.on('uncaughtException')`. `process.on('exit')` cannot await the
deregistration fetch; the reaper covers this case."

The reaper **exists and runs**: beacon `agent-reaper.ts` (wired at
`drone-beacon/src/index.ts:576`, 60 s interval, 45 s grace) and coordinator
`markStrandedProcessingSessions` (1 h threshold). Live evidence:
`agent_sessions` fell **937 → 4 rows**.

**If a stricter agent-side net is ever wanted, note ADR 282 D8 rejects it
deliberately** — it would be a new decision, not a defect fix.

---

## Resulting fix scope

**Open, with a locked approach (2):**
- **D8** → enforce `allowedTools` at the `runtime__list_tools` seam (DEC-A).
- **D15** → align `--beacon` to the beacon's read surface; refuse lifecycle
  verbs clearly (DEC-B).

**Open, approach not yet grilled (7):** D1, D2, D3, D4, D5, D12, D16.

**Partly open, no new decision:** D6 (a)+(d) unguarded redeem / stale cert pin.
D18 bookkeeping only.

**Reclassified, no code work (6):** D7, D10, D11, D13, D17 (already fixed);
D14, D9(a) (by design, DEC-C/DEC-D).

## Workstreams for the un-grilled work

1. **Search/edit semantics (2):** D1, D2.
2. **Coordinator extension protocol (2):** D3 + D4 — same file
   (`drone-coordinator/src/beacon-ws.ts`); ship together.
3. **Beacon/gateway injection (3):** D5, D6, D12.
4. **Quick win (1):** D16.

(The earlier plan called D16 a "tiny two-line text fix"; the grilling pass
found it is not — see `D16-apply-diff-param.md` and the grilling notes.)
