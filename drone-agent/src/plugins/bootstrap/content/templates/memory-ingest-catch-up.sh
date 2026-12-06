#!/usr/bin/env bash
# Gradual catch-up ingest for the swarm memory pipeline.
# Template: drone-agent bootstrap. Installed by the memory-ingest playbook.
# Drains ended sessions newest-first,
# BATCH_LIMIT per query, until the backlog is empty or the time budget runs
# out. Each session goes through the session-end ingest hook.
#
# --- Tunable dials -----------------------------------------------------------
# BATCH_LIMIT (default 10): how many ended sessions to request per query.
#   Raise it for a large backlog; the loop drains until the budget runs out.
# CATCHUP_BUDGET_SECS (default 2400): time budget for one cron tick. cron fires
#   hourly, so keep this well under 3600.
#
# Checks that can be loosened on request:
#   The no-progress break stops a pass that changed nothing. It can be relaxed
#   if you prefer the run to keep retrying inside one tick.
#
# Checks that can be added on request:
#   A minimum backlog size below which the run does nothing (skip the work when
#   only a few sessions are waiting).
# -----------------------------------------------------------------------------
set -euo pipefail

# Single-instance guard: a hung librarian child must not stack concurrent
# catch-up batches. Non-blocking flock on a dedicated fd; exit quietly so
# cron noise stays clean. This is a DIFFERENT lock file from the ingest lock
# below, so a child hook can take that one without deadlocking on this one.
exec 9>"$HOME/.drone-swarm-memory/.catchup.lock"
flock -n 9 || { echo "catch-up: another instance is running; exiting"; exit 0; }

COORDINATOR_URL="${DRONE_COORDINATOR_URL:-http://localhost:3456}"
BATCH_LIMIT="10"
INGEST_HOOK="$HOME/.drone-swarm-memory/bin/session-end-ingest.sh"
LIBRARIAN_PERSONA="coordinator-wiki-librarian"
DRONE_SWARM="@DRONE_SWARM@"

# Time budget for one cron tick. cron fires hourly, so keep this well under
# 3600s. Without a drain loop a single batch per hour can never clear a real
# backlog (235 ended sessions at 1/run = 235 hours). Each hook invocation is
# serialized by the hook's own ingest lock, so this cannot start parallel
# librarians - the budget buys throughput by not idling between batches.
CATCHUP_BUDGET_SECS="${CATCHUP_BUDGET_SECS:-2400}"
deadline=$((SECONDS + CATCHUP_BUDGET_SECS))

failed=0
ingested=0
dismissed=0
pass=0

while [ "$SECONDS" -lt "$deadline" ]; do
  pass=$((pass + 1))
  sessions_json="$( "$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session list --status ended --limit "$BATCH_LIMIT")"
  rows="$(printf '%s' "$sessions_json" | node -e 'const fs=require("node:fs");const d=JSON.parse(fs.readFileSync(0,"utf8"));for(const s of (d.sessions ?? []))process.stdout.write(String(s.id)+"\t"+(s.personaId||"")+"\n")')"

  if [ -z "$rows" ]; then
    echo "catch-up: no ended sessions to ingest"
    break
  fi

  moved=0
  while IFS=$'	' read -r id persona; do
    [ -n "$id" ] || continue
    [ "$SECONDS" -lt "$deadline" ] || break
    if [ "$persona" = "$LIBRARIAN_PERSONA" ]; then
      # Claim the session first (ended → processing) — /processed only allows
      # processing → processed, so marking an ended session directly 409s. A
      # concurrent run may have already claimed it (409) — that's fine, we just
      # need it in 'processing' before marking processed.
      "$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session process "$id" > /dev/null || true
      "$DRONE_SWARM" --coordinator "$COORDINATOR_URL" session processed "$id" \
        --summary "skipped: librarian self-session (list-level guard)"
      dismissed=$((dismissed + 1))
      moved=$((moved + 1))
      echo "catch-up: dismissed librarian session $id"
      continue
    fi
    if bash "$INGEST_HOOK" "$id"; then
      ingested=$((ingested + 1))
      moved=$((moved + 1))
    else
      echo "catch-up: ingest failed for session $id (continuing)" >&2
      failed=$((failed + 1))
    fi
  done <<< "$rows"

  # A pass that changed nothing would re-read the same rows forever (a hook
  # that fails before claiming leaves its session 'ended'). Stop and let the
  # next cron tick retry rather than hot-looping the API.
  if [ "$moved" -eq 0 ]; then
    echo "catch-up: no progress in pass $pass; stopping so the next run retries" >&2
    break
  fi
done

echo "catch-up: drained $ingested session(s), dismissed $dismissed librarian session(s), $failed failure(s) in $pass pass(es); $SECONDS s of ${CATCHUP_BUDGET_SECS}s budget used"
exit 0
