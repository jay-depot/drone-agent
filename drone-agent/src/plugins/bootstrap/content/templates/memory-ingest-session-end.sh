#!/usr/bin/env bash
# Session-end ingest hook for the swarm memory pipeline.
# Template: drone-agent bootstrap. Installed by the memory-ingest playbook.
# The coordinator substitutes
# {session_id} and runs this with /bin/sh -c; exit code 0 = ingested.
#
# --- Tunable dials -----------------------------------------------------------
# INGEST_LOCK_WAIT_SECS (default 120): how long to wait for the single-instance
#   ingest lock before giving up. Raise it when a slow librarian is often
#   skipped; keep it well below the coordinator's session-end command timeout.
# LIBRARIAN_TIMEOUT_SECS (default 240): hard wall-clock cap on the librarian.
#   Raise it for very large sessions; if you raise it, ALSO raise the
#   coordinator's session-end command timeout so this cap stays below it.
#
# Checks that can be loosened on request:
#   The self-ingest guard skips sessions owned by the librarian persona. It can
#   be relaxed or removed if you want the librarian's own sessions ingested.
#
# Checks that can be added on request:
#   A transcript size check (skip or split sessions above a byte threshold).
#   A second notification target beside $SWARM_NOTIFY.
# -----------------------------------------------------------------------------
set -euo pipefail

SESSION_ID="${1:?usage: session-end-ingest.sh <session_id>}"
COORDINATOR_URL="${DRONE_COORDINATOR_URL:-http://localhost:3456}"

# Single-instance guard: exactly ONE librarian may run at a time. The
# librarian is the biggest memory consumer on the host, so a second
# concurrent ingest is an OOM risk, not a speed-up. The lock is taken BEFORE
# the session is claimed — giving up leaves the session 'ended', which the
# next catch-up pass retries, and no session is stranded in 'processing'.
# No ERR-trap notify on the give-up path: deferral is normal, not a failure.
# The wait is kept well below the coordinator's session-end command timeout
# (300s default) so that giving up happens with budget left: a hook that gave
# up only after 240s would start ingesting and then be killed mid-run, which
# strands the session in 'processing'. Giving up early leaves it 'ended' and
# the next catch-up pass retries it.
INGEST_LOCK_WAIT_SECS="${INGEST_LOCK_WAIT_SECS:-120}"
exec 9>"$HOME/.drone-swarm-memory/.ingest.lock"
if ! flock -w "$INGEST_LOCK_WAIT_SECS" 9; then
  echo "ingest: another ingest still running after ${INGEST_LOCK_WAIT_SECS}s; session $SESSION_ID left ended for retry" >&2
  exit 1
fi
LIBRARIAN_PERSONA="coordinator-wiki-librarian"
DRONE_SWARM="@DRONE_SWARM@"
DRONE_AGENT="@DRONE_AGENT@"

# Claim the session first (ended → processing) so concurrent runs skip it.
"$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session process "$SESSION_ID" > /dev/null

# Self-ingest guard: the librarian must not ingest its own sessions.
# Skip = mark processed (NOT leave-as-ended, which would re-queue the
# session forever and starve the catch-up batch) and exit 0.
# session get returns just the session metadata (personaId, status, ...) — NOT
# the full event log, which can be huge (giant tool-result payloads) and
# truncates at the transport limit, producing malformed JSON. Reading the
# persona here avoids both the truncation and spawning an agent.
session_persona="$("$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session get "$SESSION_ID" | node -e 'const fs=require("node:fs");const t=JSON.parse(fs.readFileSync(0,"utf8"));process.stdout.write(String(t.personaId || ""))')"
if [ "$session_persona" = "$LIBRARIAN_PERSONA" ]; then
  "$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session processed "$SESSION_ID" \
    --summary "skipped: librarian self-session (self-ingest guard)"
  echo "self-ingest guard: session $SESSION_ID is a $LIBRARIAN_PERSONA session; skipped"
  exit 0
fi

# Read the --- Turn N --- transcript and queue it to a headless librarian.
transcript_json="$("$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session transcript "$SESSION_ID")"

kickoff="$(printf '%s' "$transcript_json" | node -e 'const fs=require("node:fs");const t=JSON.parse(fs.readFileSync(0,"utf8"));process.stdout.write(JSON.stringify({type:"kickoff",task:t}))')"

# Hard wall-clock cap on the librarian. Without it a hung agent pins this hook
# forever: main().catch in the agent used to set process.exitCode instead of
# calling process.exit(), so after any fatal error the process kept running for
# as long as the MCP child processes held the event loop open. One such hang
# blocked the ingest lock for 18 hours and stranded every session behind it.
#
# MUST stay BELOW the coordinator's session-end command timeout
# (DEFAULT_COMMAND_TIMEOUT_MS = 300000 in drone-coordinator/src/command-timeout.ts).
# If it were larger the coordinator would kill this hook first and the failure
# notification would never run — the silent-failure mode this guard exists for.
LIBRARIAN_TIMEOUT_SECS="${LIBRARIAN_TIMEOUT_SECS:-240}"
LIBRARIAN_KILL_GRACE_SECS="${LIBRARIAN_KILL_GRACE_SECS:-10}"
TIMEOUT_BIN="$(command -v timeout || true)"

# Build the launch vector outside-in so each wrapper is optional: the agent,
# then choom, then timeout. An array keeps quoting safe when a wrapper is absent.
LAUNCH=( "$DRONE_AGENT" --output-json --once --persona "$LIBRARIAN_PERSONA" )
if [ -n "${CHOOM:-}" ]; then
  LAUNCH=( "$CHOOM" -n 1000 -- "${LAUNCH[@]}" )
fi
if [ -n "$TIMEOUT_BIN" ]; then
  LAUNCH=( "$TIMEOUT_BIN" -k "$LIBRARIAN_KILL_GRACE_SECS" \
    "$LIBRARIAN_TIMEOUT_SECS" "${LAUNCH[@]}" )
fi

# 9>&- closes the lock fd for the librarian: a grandchild that outlives the
# agent would otherwise inherit the open file description and pin the ingest
# lock forever, starving every later ingest.
#
# stderr is CAPTURED, not discarded: a failing librarian used to leave no
# evidence at all, so the notification could only say "the agent failed",
# never why. The captured tail rides along with the notification.
LIBRARIAN_STDERR="$HOME/.drone-swarm-memory/librarian-stderr.log"
if printf '%s\n' "$kickoff" | "${LAUNCH[@]}" > /dev/null 2>"$LIBRARIAN_STDERR" 9>&-; then
  "$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session processed "$SESSION_ID" \
    --summary "ingested into memory wiki by session-end-ingest.sh"
else
  rc=$?
  if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
    reason="the librarian agent TIMED OUT after ${LIBRARIAN_TIMEOUT_SECS}s and was killed"
  else
    reason="the librarian agent failed (exit ${rc})"
  fi
  detail="$(grep -iE 'error|throw|cannot|undefined|invalid|denied|ENOENT|heap|out of memory' \
    "$LIBRARIAN_STDERR" 2>/dev/null | tail -3 | tr '\n' ' ' | cut -c1-300)"
  # Absolute $HOME path, like the drone-swarm/drone-agent references above:
  # this hook runs under the coordinator's PATH and cron's minimal PATH, and
  # neither contains ~/.local/bin.
  SWARM_NOTIFY="$HOME/.local/bin/swarm-notify"
  if [ -x "$SWARM_NOTIFY" ]; then
    "$SWARM_NOTIFY" --source ingest \
      "❌ ingest: session $SESSION_ID — $reason; left in 'processing'.${detail:+ Detail: $detail}" \
      >/dev/null 2>&1 || true
  fi
  echo "librarian agent failed for session $SESSION_ID ($reason; left in processing)" >&2
  [ -n "$detail" ] && echo "  detail: $detail" >&2
  exit 1
fi
