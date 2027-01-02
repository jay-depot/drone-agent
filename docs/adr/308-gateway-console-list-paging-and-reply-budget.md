---
tags:
  [
    decision,
    drone-gateway,
    drone-coordinator,
    swarm-console,
    paging,
    reply-budget,
    bug-fix,
  ]
related:
  [
    223-gateway-swarm-console-control-surface.md,
    268-gateway-outbound-message-splitting.md,
    190-coordinator-session-archive.md,
    305-gateway-dispatch-error-containment.md,
    306-gateway-inject-error-mapping.md,
    307-executable-resolution-standard-dirs.md,
  ]
---

# 308 — Swarm-console list commands page by default and refuse an oversize reply

**Status**: Implemented

## Context

The `drone-gateway` chat control surface is named `swarm-console`. Four commands
list data: `swarm.session.list`, `swarm.persona.list`, `swarm.skill.list`, and
`swarm.beacon.list`. None had a page size.

`swarm.session.list` sent `limit: undefined` to the coordinator. The coordinator
returned every session. On this host that was 2,384 sessions, about 414 KB. ADR
[268](268-gateway-outbound-message-splitting.md) stopped the reply from killing
the gateway. But the reply was still about 100 KB: the gateway sent about five
large chat messages and cut the list in the middle. The reader could not see
what was cut.

The truncation hint was also dead. `truncationTail` showed a hint only when
`shown < total`. An unpaged list has `shown === total`. So the hint never showed
for the case that needed it.

The console was the only session-listing surface that sent neither an exclude
nor a default limit. The `drone-swarm` CLI and the coordinator UI already hid
archived sessions on the client.

## Decision

**D1 — Default page size.** The default is 50. One constant,
`DEFAULT_LIST_LIMIT = 50`, in a new file
`drone-gateway/src/console/limits.ts`. All four list commands use it.

**D2 — Server paging for sessions.** `swarm.session.list` pages on the server.
The endpoint `GET /api/sessions` already supported `limit` and `offset`.

**D3 — Client paging for the other three.** `GET /api/personas`,
`GET /api/skills`, and `GET /api/beacons` return a bare array. They do not
change. The command slices the array on the client with the shared `paginate`
helper.

**D4 — Flags.** All four list commands accept `--limit` and `--offset`. The
parser treats an undeclared flag as boolean `true`, so both names are added to
the `valueFlags` array of each command.

**D5 — Archived default.** The endpoint `GET /api/sessions` hides archived
sessions by default. A new query parameter `includeArchived` includes them. An
explicit `status` parameter cancels the default hide. An explicit `exclude`
parameter is used as given. The rule lives in one helper, `resolveSessionExclude`,
in `drone-coordinator/src/routes/swarm.ts`.

**D6 — Console opt-out.** `swarm.session.list` accepts `--include-archived`. It
sends `includeArchived=1`.

**D7 — A limit of 0 means "no rows".** The database function `listSwarmSessions`
honors `limit: 0`. Before this change it treated 0 as "no limit".

**D8 — Budget value.** The reply budget is 20,000 characters. It reuses the
constant `DEFAULT_MAX_CHUNK_CHARS` from `drone-gateway/src/split-message.ts`. No
new constant.

**D9 — Budget seam.** The budget is enforced in one place: the surface
`drone-gateway/src/surfaces/swarm-console.ts`, after `command.run`. The budget
applies to JSON output too. The reply is refused, not cut.

**D10 — Truncation tail.** Form:
`… {total-shown} more (showing {offset+1} to {offset+shown} of {total}; use --limit/--offset)`.
The tail shows when `shown < total` and `shown > 0`.

**D11 — Empty page with rows.** Form:
`… {total} more (Overrun. {reason}. use --limit/--offset)`. The reason is one of:
`limit 0`, `{offset} > {total}`, `{offset} >= {total}`.

**D12 — Record.** The change is a patch for `drone-gateway` and
`drone-coordinator`. It is recorded in this ADR and in one changeset.

## Consequences

- A list reply is bounded by a default of 50 rows and a hard budget of 20,000
  characters. An oversize reply is refused with a message that names the fix.
- The `mcp-swarm` `swarm.session.list` tool and the agent `/swarm-session list`
  command inherit the new archived default. That blast radius is accepted. A
  caller that wants archived rows passes `includeArchived=1`.
- The beacon proxy `GET /sessions` forwards the new `includeArchived` parameter,
  and `mcp-swarm` exposes it in the `swarm.session.list` parameter schema.
- The dead truncation hint is gone. The hint now fires for an unpaged list over
  the default size, and each overrun form states its real reason.

## Tests

- `drone-gateway/test/console-format.test.ts` — the complete-page case, the
  middle-page tail, the three overrun forms, the empty page, and the budget.
- `drone-gateway/test/console-commands.test.ts` — the default page, the
  `--include-archived` case, a non-numeric limit, the session tail, and a
  persona page of 10 over 60 rows.
- `drone-gateway/test/swarm-console-surface.test.ts` — a reply over the budget
  is refused.
- `drone-coordinator/test/routes/swarm.test.ts` — the archived default, the
  `includeArchived=1` opt-in, the `status=archived` opt-in, and `limit=0`.
- `drone-coordinator/test/db.test.ts` — `listSwarmSessions({ limit: 0 })`
  returns no rows.
- `drone-beacon/test/sessions.test.ts` — the proxy forwards `includeArchived`.
- `mcp-swarm/test/mapping.test.ts` — the path builder puts `includeArchived` in
  the querystring.

## Related

- [223-gateway-swarm-console-control-surface](223-gateway-swarm-console-control-surface.md)
  — the control surface whose D6 intent ("pass `--limit`/`--offset` through and
  append an explicit tail when truncated") this change completes
- [268-gateway-outbound-message-splitting](268-gateway-outbound-message-splitting.md)
  — the splitter whose `DEFAULT_MAX_CHUNK_CHARS` is reused as the reply budget
- [190-coordinator-session-archive](190-coordinator-session-archive.md) — the
  session archive whose `exclude` parameter the new default builds on
- [305-gateway-dispatch-error-containment](305-gateway-dispatch-error-containment.md),
  [306-gateway-inject-error-mapping](306-gateway-inject-error-mapping.md),
  [307-executable-resolution-standard-dirs](307-executable-resolution-standard-dirs.md)
  — the sibling gateway bug-fix family
