# Decisions — fix scope for the 18 verified defects

**Recorded:** 2026-12-31 · **Pinned verification commit:** `973128c0e8a4b7b24897cbeb69305f0f19421619`

Decision record. Evidence, anchors and "facts the fix needs" live in the sibling
`D01-*.md` … `D18-*.md` records. Decisions are `DEC-A` … `DEC-J`, NOT `D1`…`D4`, to avoid
colliding with the defect ids.

| Decision | Defect                                | Chosen                                                     |
| -------- | ------------------------------------- | ---------------------------------------------------------- |
| DEC-A    | D8 — MCP per-server `allowedTools`    | Enforce at the `runtime__list_tools` seam                  |
| DEC-B    | D15 — `drone-swarm --beacon` dialect  | Align to the beacon's read surface; refuse lifecycle verbs |
| DEC-C    | D14 — inbound media                   | **No code work** (by design)                               |
| DEC-D    | D9 — abnormal agent exit (residual a) | **No code work** (by design)                               |
| DEC-E    | D16 — `file__apply_diff` parameter    | Discriminating error + name the parameter; no alias        |
| DEC-F    | D1 — partial-apply reporting          | Unify all four patch tools                                 |
| DEC-G    | D2 — `search__text` glob              | Re-anchor to `path` + `--` terminator                      |
| DEC-H    | D3 — extension version gate           | Error frame + terminal close code (both)                   |
| DEC-I    | D4 — `ui` tier                        | One shared predicate at inject and invoke                  |
| DEC-J    | D5 — injectionAck                     | Bounded retry + surface pending/exhausted                  |

---

## DEC-A — D8: enforce at the list seam

Filter a server's tools so an allowlisted-out tool never appears in `runtime__list_tools` and cannot
be mounted.
**Rejected:** delete the field (breaks users who set it); enforce at mount only (still advertised).
**Why:** the field is in the public schema (`drone-core/src/config-types.ts:433,:472`) and the sibling
persona `allowedTools` **is** enforced at this seam
(`drone-agent/src/runtime/plugin-engine.ts:1122`). Reused pattern, so config means what it says.

## DEC-B — D15: align `--beacon` to the beacon's real surface

`session list` → `GET /sessions`; keep `session transcript`; make `log`, `get` and the four lifecycle
verbs refuse with a clear message ("the beacon is a read-through; use `--coordinator`").
**Rejected:** widen the beacon to proxy mutations (contradicts ADR 146's reads-only trust model; needs
its own ADR); drop `--beacon` for everything but the two reads.
**Why:** ADR 146 — session reads proxy through the beacon; the beacon is "a pure pass-through"
serving exactly `GET /sessions` and `GET /sessions/:id/transcript`.

## DEC-C — D14: no code work (by design)

ADR 326: D3 (local spawn mode only; the coordinator path logs-and-drops), D11 (`media.enabled`
defaults `false`), and "Enabling the coordinator path now" is **Rejected**. The drop is logged, not
silent. A coordinator image path would be a new feature (own ADR).

## DEC-D — D9 (residual a): no code work (by design)

ADR 282 **D8**: "No global safety net. No `process.on('exit')` and no `process.on('uncaughtException')`
… the reaper covers this case." Reaper verified live (`agent_sessions` 937 → 4). A stricter agent-side
net would be a new decision, not a fix.

## DEC-E — D16: discriminating error + name the parameter (no alias)

When `patch` is missing but a plausible alias key is present (`diff`, `changes`, `content`), say so
explicitly. State the parameter name plainly in the description and the `patch` property description.
**Rejected:** accept `diff` as an alias (contradicts the schema's own `additionalProperties: false`);
refuse-and-teach without the discriminating message.
**Why:** one error sentence names the _string_ when the fault may be the _key_, so the model retries a
patch _format_ — the mechanism behind 23 recurrences. The headerless-collapse sub-claim is largely
superseded by ADR 265/266; note it, do not fix it here.

## DEC-F — D1: unify all four patch tools

One shared partial-result builder for `file__apply_diff`, `memory__manage edit`, `notepad__manage edit`,
`wiki_edit`. All four report a partial write the same way, keeping `diff` + `summary`.
**Rejected:** the three edit tools only (leaves `file__apply_diff` as the next recurrence); all four but
keep `file__apply_diff` throwing.
**Why:** the rule is implemented four times, three differently. The correct shape already exists
(`EditBodyOutcome`), so the work is to _return_ it everywhere. `file__apply_diff` currently throws after
a successful partial write. Matches the project principle: extract the rule into one shared function.

## DEC-G — D2: re-anchor the glob to `path` (+ `--` terminator)

Run the search so the glob resolves relative to the `path` argument (subprocess cwd = search root, root
passed as `.`). Always pass `--` before the pattern.
**Rejected:** probe-and-report only (leaves the surprising rule).
**Why — measured:** `rg --glob` resolves against the **process CWD**, not the search root; a
directory-bearing glob then matches nothing, `rg` exits 1, and the tool reports a confident
`resultCount: 0`. The operator's call: the model's intent is "under this path", and the documented
example (`*.ts`) is the one shape that hides the trap. The fix must also handle that reported paths
change (`./x.ts` vs an absolute path) — `rg` has no `--absolute-path` here.

## DEC-H — D3: error frame + terminal close code (both)

On a manifest `protocolVersion` mismatch, send an `error` frame with the diagnosis, then
`socket.close(4003, …)`. Teach the client to handle the `error` frame and treat `4003` as **terminal**.
**Rejected:** close-only; frame-only.
**Why:** the gate returns but **keeps the socket open**, and the client only sets `admitted` on an
inbound `event` frame — so a mismatched node sits connected, never admitted, silently, forever. The
defect is the silence, not the strictness. The coded-close precedent (4001/4002) already exists.

## DEC-I — D4: one shared predicate at inject and invoke

Extract `isCapabilityCallableBy(cap, caller)`; use it at **inject** (`resolveToolSelections`) to drop a
`ui`-tier selection, and at **invoke** (`routes/extensions.ts:59`) to keep the 403.
**Rejected:** filter at inject only (two copies again — the very defect); filter agent-side only
(furthest from the trust boundary; needs the payload widened).
**Why:** the defect is two copies of one rule that already disagree. The tier is a property of the
**caller**, so only the coordinator can check it; the extension's own filter is belt-and-braces, not the
guard.

## DEC-J — D5: bounded retry + surface the failure

On `injectTools` returning `applied:false`, re-attempt on a bounded backoff (250 ms → 500 ms → 1 s →
2 s, aborting on session end or budget exhaustion). Mark the session **pending** so `isReady()` reports
pending rather than absent, and on exhaustion log at warn **and** surface it rather than returning
silently.
**Rejected:** retry only (leaves the silence — half the defect); event-driven on a "agent ready" signal
(the true root-cause fix, but it depends on a ready-signal not confirmed to exist on this path, and
would block the fix).
**Why:** the defect is two-fold — no retry _and_ silence. `registerSession` runs once (from `engine.ts:166`
on `sessionStarted`); `applied:false` warns and returns; the `.catch` swallows; the readiness wait is 5 s
and then the session is never schedulable. (b) removes both halves with no new dependency, and leaves
the door open for the event-driven form later.

---

## DEC-K — D6 beacon pre-approval: BOOTSTRAP-EXIT, plus a RUNNING-BEACON RELOAD

**Chosen:** (a) the bootstrap pattern, exactly like `drone-gateway` and `mcp-swarm` — wrap the redeem
in try/catch, `process.exit(1)` on failure, print `"Pre-approval complete. Exiting."`, `return` on
success. The flag must then be **removed from the unit** after first use.

**Operator addition, which is part of this decision — the running beacon must reload.** A beacon
service may already be running (systemd) while the one-shot redeem runs. That running process holds
the **old** keys in memory and must pick up the newly-written ones **before it tries to connect
again**. The mechanism for that reload is the _open sub-question_ below.

**Rejected:** (b) service pattern, guarded-idempotent-fail-fast — the operator prefers the
gateway/mcp-swarm one-shot shape; (c) service pattern, fail-soft — recreates exactly the
"starts untrusted with only a warn line" failure this exercise exists to remove.

**Why (a):** both `drone-gateway/src/index.ts:148-171` and `mcp-swarm/src/index.ts:207-223` already
do it right (wrap; exit 1 on failure; `"Pre-approval complete. Exiting."`; `return`). The beacon is
the **only** consumer that neither guards nor exits. Sub-claim (a) is confirmed: the redeem call at
`drone-beacon/src/index.ts:451` is outside any try/catch, `main()` is bare (`:693`), and there are
zero `unhandledRejection`/`uncaughtException` handlers in `drone-beacon/src` — so a throw kills the
process before `app.listen` (`:676`).

**Facts the fix needs:**

- Sub-claim (b) is CHANGED-SHAPE, not what the record said: the coordinator **does** burn the token
  atomically (409 `TOKEN_ALREADY_BURNED`). The beacon simply never exits, so it re-reads the token
  file every start — a **crash-loop** risk if the flag stays in the unit, not a double-spend.
- Sub-claim (d) is confirmed: `saveCoordinatorTrust(… tlsCertPem: token.tlsCertPem)`
  (`pre-approval-redeem.ts:103-105`) pins the token's cert, and `initCoordinatorTrust`
  (`coordinator-trust.ts:42-47`) loads the **stored pin first** and returns — so a rotated
  coordinator cert invalidates an old token's pin.
- **The reload sub-question has a duplicated-state hazard** (same shape as D4): trust state is
  module-level in **two** modules (`coordinator-trust.ts:16` and `coordinator-ws.ts:44`), and the pin
  is additionally **captured** into the coordinator client (`index.ts:493`) and the outbox flusher
  (`index.ts:637`, `outbox-flusher.ts:111`) — while `:637` already calls the live
  `getCoordinatorCertPem()`. Two paths, one rule, already disagreeing.
- There is **no** reload surface today: no SIGHUP handler, no admin/control/reload route
  (`GET /coordinator/trust` is read-only). The reconnect loop exists (1 s → 30 s backoff,
  `coordinator-ws.ts`) and re-announces the fingerprint on `open` — but it never re-reads the trust
  file.

---

## DEC-L — D6 reload surface: RELOAD ON (RE)CONNECT + SIGHUP (both)

**Chosen:** (c).

- **(a) Reload on coordinator (re)connect** — at the top of the beacon's `connect()`
  (`drone-beacon/src/coordinator-ws.ts`), re-read the identity, TLS material, and
  `coordinator-trust.json`, and re-arm the captured pins. No new IPC, and it fires exactly in the
  enrolment case, because a stale-pinned/unapproved beacon is already in the reconnect backoff loop
  (1 s → 30 s). Worst-case delay = the backoff.
- **(b) SIGHUP reload** — add a `SIGHUP` handler doing the same read, so the operator can reload
  immediately (`systemctl reload drone-beacon` / `kill -HUP`) without waiting out a backoff.

**Out of scope (deliberate):** the HTTP control endpoint (`POST /coordinator/reload`) with the
"wait while I redeem" gate. It is a _politeness_ fix — the race is harmless because the beacon simply
fails and retries — so it is not worth the new surface in this change.

**Prerequisite — unify the duplicated trust state.** Reload must update **one** pin, not two:

- Trust state is module-level in **two** modules — `coordinator-trust.ts:16` and
  `coordinator-ws.ts:44`.
- The pin is additionally **captured** into the coordinator client (`index.ts:493`) and the outbox
  flusher (`index.ts:637`, `outbox-flusher.ts:111`) — though `:637` already calls the live
  `getCoordinatorCertPem()`, so the two paths already disagree. Same "two copies of one rule" hazard
  as D4 (DEC-I).

**The reload must cover identity + TLS identity + pin together.** Reloading only the pin is not
enough: if the identity was regenerated, a stale-key beacon re-registers and gets a **403 public-key
mismatch** (see `beacon-pre-approval-token-redemption-defects`, the existing-record table).

**Facts the fix needs:**

- No reload surface exists today: no SIGHUP handler, no admin/control/reload route
  (`GET /coordinator/trust` is read-only). The reconnect loop re-announces the fingerprint on `open`
  but never re-reads the trust file.
- The one-shot redeem writes three things: `beacon-identity.json`, the TLS identity, and
  `coordinator-trust.json`.

---

## DEC-M — D12 coordinator WS event id: ASSIGN AN ID + MERGE BY ID

**Chosen:** (a) Both halves.

- Give `publishEvent` (`drone-coordinator/src/ws-pubsub.ts:37`) an id: the DB row id for a
  **persisted** event (`swarm_events.id TEXT PRIMARY KEY`), a generated uuid for a **transient**
  notification (e.g. `extension.bundle`, `routes/extensions.ts:232`, which has no DB row).
- Make the UI **merge** rather than overwrite: REST sets the baseline, the WS handler appends only
  if the id is unseen.

**Rejected:** (b) fix the UI merge only with a composite key (fragile — a key of
`eventType` + payload + arrival time mis-dedupes two genuinely distinct events with the same shape);
(c) add the id only for React keys (cosmetic — fixes the warning, not the clobber).

**Why (a):** the defect is the **pair** — an id with no merge leaves the clobber, and a merge with no
id cannot dedupe.

**Facts the fix needs:**

- Today the WS payload is `{ type, sessionId, eventType, payload }` with no id
  (`ws-pubsub.ts:42-47`); the UI synthesizes `ws-${localEventIdRef.current += 1}`
  (`session-detail.tsx:178`); and the REST fetch is an unconditional `setEvents(data)`
  (`:140`) — overwrite-by-source, not merge.
- **There is no single id space today.** The stream mixes persisted rows (which already have
  `swarm_events.id`) with transient notifications (which have none). "Decide what identifies a
  transient notification" is part of the change, not a detail.
- **Sweep cost: `publishMutationEvent` has 31 call sites** across `drone-coordinator/src`. Any
  payload-shape change touches all of them.
- The live-chat path (`view === 'chat'`) uses `setLiveChatItems` with the server-provided
  `feedItem.id` and is **not** affected by the raw-events overwrite; the id synthesis is only on the
  raw `events` array.

---

## Progress tracker

| Workstream                         | Defects     | Status                       |
| ---------------------------------- | ----------- | ---------------------------- |
| 1 — quick win                      | D16         | DEC-E ✓                      |
| 2 — search/edit semantics          | D1, D2      | DEC-F, DEC-G ✓               |
| 3 — coordinator extension protocol | D3, D4      | DEC-H, DEC-I ✓               |
| 4 — beacon/gateway injection       | D5, D6, D12 | DEC-J, DEC-K, DEC-L, DEC-M ✓ |

**Grilling COMPLETE.** All 12 decisions locked.

**Ready to plan (10):** D1, D2, D3, D4, D5, D6, D8, D12, D15, D16.

**No code work (6):** D7, D10, D11, D13, D14, D17, D18 (already fixed or by design).
