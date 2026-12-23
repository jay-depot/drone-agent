# Set up memory ingest

## What this gives you

A searchable knowledge base that grows by itself. When a session ends on the
coordinator host, a headless "librarian" agent reads the session and writes what
it learned into the swarm wiki. An hourly job catches up on missed sessions.
The swarm then answers new questions from what earlier sessions learned.

## What you need

- A running coordinator and a beacon on the same host. See the coordinator
  playbook.
- The `drone-swarm` binary on your PATH on this host.
- The `drone-agent` binary on your PATH on this host.
- Permission to add a crontab entry for your user.
- Permission to restart the coordinator.
- A session started with the `file` and `cron` plugins. The steps below call
  `file__write` and `cron__ensure`, and both plugins are opt-in. Start the agent
  with `drone-agent --plugin bootstrap --plugin file --plugin cron`.
- A place to keep the coordinator URL that survives a reboot. Decide the safe
  storage with the agent before you continue.

## Steps

1. Make the install directory. Call `exec__run` with
   `mkdir -p ~/.drone-swarm-memory/bin`.

2. Install the session-end script. Call `bootstrap__read` with
   `{"id": "template-session-end-ingest"}` to get the script body. The template
   contains the placeholders `@DRONE_SWARM@` and `@DRONE_AGENT@`. Replace
   `@DRONE_SWARM@` with the output of `command -v drone-swarm` and
   `@DRONE_AGENT@` with the output of `command -v drone-agent`; get each path
   by calling `exec__run`. Then call `file__write` to write the result to
   `~/.drone-swarm-memory/bin/session-end-ingest.sh`.

3. Install the catch-up script the same way. Call `bootstrap__read` with
   `{"id": "template-catch-up-ingest"}`, substitute `@DRONE_SWARM@` and
   `@DRONE_AGENT@`, then call `file__write` to write it to
   `~/.drone-swarm-memory/bin/catch-up-ingest.sh`.

4. Make both scripts runnable. Call `exec__run` with
   `chmod 0755 ~/.drone-swarm-memory/bin/session-end-ingest.sh
~/.drone-swarm-memory/bin/catch-up-ingest.sh`. There is no chmod tool; use
   the shell.

5. Decide how to store `DRONE_COORDINATOR_URL`. The scripts read this variable
   from the environment; they do not read a config file. Discuss the safe
   storage with the agent. Put it where a cron job can read it, such as your
   user's environment for cron or a file only your user can read. Do not paste
   the URL into the scripts.

6. Add the catch-up cron entry. Call `cron__ensure` with marker
   `memory-ingest` and line
   `0 * * * * bash $HOME/.drone-swarm-memory/bin/catch-up-ingest.sh >> $HOME/.drone-swarm-memory/catch-up.log 2>&1`.
   A second call with the same marker replaces the entry instead of adding a
   duplicate.

7. Add the session-end trigger. Call `config__merge` with path
   `~/.drone-coordinator/config.json`, patch
   `{"sessionEnd":{"type":"command","command":"$HOME/.drone-swarm-memory/bin/session-end-ingest.sh {session_id}"}}`,
   and `validate` set to `server-config`. A failed schema check refuses the
   write and names the problems.

8. Restart the coordinator. Find the restart command first: on a systemd host
   run `systemctl --user list-units | grep coordinator` to get the unit name,
   or use the command you started it with. Then call `exec__run` to restart it.
   The coordinator reads its config file only at start, so the trigger is not
   live until it restarts.

9. Smoke test the pipeline. Call `exec__run` to list ended sessions with
   `drone-swarm --coordinator "$DRONE_COORDINATOR_URL" session list --status ended --limit 5`.
   Then call `exec__run` with `drone-swarm --coordinator "$DRONE_COORDINATOR_URL" wiki search "<term>"`
   for a term from one of those sessions, and confirm the wiki answers. If there
   are no ended sessions yet, run a short session, end it, and try again.

10. Record the one condition. The coordinator reads
    `~/.drone-coordinator/config.json` only when you start it with
    `--config-file ~/.drone-coordinator/config.json`. Confirm your restart
    command includes that flag, or the trigger will not load.

## Verify

- Run `drone-swarm --coordinator "$DRONE_COORDINATOR_URL" session list --status ended --limit 5`.
  It prints ended sessions as JSON.
- Run `crontab -l` and confirm one `# drone-agent: memory-ingest` marker with
  the catch-up line under it. Run `cron__ensure` twice and confirm the entry
  does not duplicate.
- End one session on this host. After the coordinator processes it, the session
  leaves the ended list, and a `drone-swarm ... wiki search` finds a page about
  it.
- Check `~/.drone-swarm-memory/catch-up.log` after an hour. The catch-up run
  logged what it ingested.

## Common problems

- **The trigger is not live (config-not-live).** The coordinator reads its
  config file only when started with `--config-file`, and only at start. Confirm
  the restart command passes `--config-file ~/.drone-coordinator/config.json`
  and that the coordinator actually restarted. Read the startup log with
  `--debug config` to see what it loaded.

- **The catch-up script fails under cron (the minimal-PATH problem).** cron runs
  with a minimal PATH, so a bare `drone-swarm` or `drone-agent` may not be
  found. The templates already use absolute paths (`@DRONE_SWARM@` and
  `@DRONE_AGENT@` were substituted with full paths). Confirm the substitution
  wrote absolute paths and not bare names.

- **The install runs twice on an edited host (run-once warning).** The scripts
  and the cron entry are idempotent, but a host where you edited the scripts by
  hand can hold a second copy. Before you install, check `crontab -l` for an
  existing marker and look in `~/.drone-swarm-memory/bin/` for older scripts.
  Remove the old ones before you install.
