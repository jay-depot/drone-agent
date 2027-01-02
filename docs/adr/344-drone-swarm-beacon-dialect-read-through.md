# 344 — Align the `drone-swarm` `--beacon` dialect to the beacon's read surface

**Status**: Implemented (2026-12-31, branch `fix/verified-defects-2026-12`)

## Context

The `drone-swarm` CLI picks one of two route dialects from the `--beacon` /
`--coordinator` flags (`resolveAddress`, `drone-swarm/src/address.ts`). The
`--coordinator` dialect works. The `--beacon` dialect was stale, so every
session subcommand except `transcript` failed with a 404.

The beacon serves exactly two session routes
(`drone-beacon/src/routes/sessions.ts`):

- `GET /sessions`
- `GET /sessions/:id/transcript`

The beacon has no session lifecycle routes. The client
(`drone-swarm/src/client.ts`) called these paths instead:

| Method                 | Path called (beacon)           | Beacon serves it?           |
| ---------------------- | ------------------------------ | --------------------------- |
| `listSessions`         | `GET /sync/sessions`           | no — serves `GET /sessions` |
| `getSessionLog`        | `GET /sync/sessions/:id/log`   | no                          |
| `getSession`           | `GET /sync/sessions/:id`       | no                          |
| `getSessionTranscript` | `GET /sessions/:id/transcript` | yes                         |
| `processSession`       | `POST /sessions/:id/process`   | no                          |
| `markSessionProcessed` | `POST /sessions/:id/processed` | no                          |
| `archiveSession`       | `POST /sessions/:id/archive`   | no                          |
| `restoreSession`       | `POST /sessions/:id/restore`   | no                          |

Only `listSessions`, `getSessionLog` and `getSession` read `this.target` to
choose a path. `getSessionTranscript` and the four lifecycle verbs use one
path for both targets. This is why `transcript` works against a beacon and the
rest do not.

## Decision

Align the `--beacon` dialect to the beacon's real surface, and refuse the
lifecycle verbs without an HTTP call.

1. `listSessions` builds `GET /sessions` for both targets. The stale
   `/sync/sessions` path is gone. The `--coordinator` branch is unchanged. The
   `url()` prefix (`/api` for the coordinator, none for the beacon) is
   unchanged.
2. `getSessionTranscript` is unchanged: `GET /sessions/:id/transcript`.
3. `getSessionLog`, `getSession`, `processSession`, `markSessionProcessed`,
   `archiveSession` and `restoreSession` call one guard,
   `requireCoordinatorTarget()`, at the top of the method. On the beacon target
   the guard throws an `ApiError` before any HTTP call, with this message:

   > The beacon is a read-through. Use --coordinator for session log, get,
   > process, processed, archive, and restore.

   The CLI `main` catch block already maps an `ApiError` to `console.error`
   plus exit code 1 (`drone-swarm/src/index.ts`). This behaviour is unchanged.

Rejected: widen the beacon to proxy mutations. ADR 146 makes the beacon a
reads-only pass-through, and a write proxy would need its own ADR. Rejected:
drop `--beacon` for everything but the two reads — the clear refusal is better
than a missing command.

## Consequences

- `drone-swarm --beacon <url> session list` now returns the coordinator's
  session list through the beacon, instead of a 404.
- `drone-swarm --beacon <url> session transcript <id>` still works.
- The six coordinator-only verbs stop with one clear message and exit code 1.
  The operator sees the fix, not a bare 404.
- The coordinator dialect is unchanged. Every verb still builds its
  `/api/sessions...` path.
- A future need to drive the lifecycle from a beacon is a new decision, not a
  change to this one.

## Verification

`drone-swarm/test/beacon-dialect.test.ts`:

- The beacon dialect builds exactly `GET /sessions` and
  `GET /sessions/:id/transcript`. A route-set assertion states this.
- Each of the six coordinator-only verbs rejects with the read-through message
  on the beacon target and issues zero HTTP calls.
- The coordinator dialect still builds all eight `/api/sessions...` paths.
- The CLI entrypoint exits 1 and prints the message for a refused verb.

Each check was proven to discriminate: breaking the fix makes the matching
test fail; restoring it makes the test pass.
