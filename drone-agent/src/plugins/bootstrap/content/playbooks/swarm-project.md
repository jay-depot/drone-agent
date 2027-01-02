# Set up a swarm project

## What this gives you

A kanban board for your swarm. You make projects, columns, and cards, and you
set a rule: when a card moves to a column, the swarm starts an agent session to
work on that card. The agent can also read and move cards itself. The board
appears inside the coordinator web interface.

## What you need

- A running coordinator (see the coordinator playbook) and a beacon on its host.
- The coordinator's web address (its web port, 8080 by default).
- The workspace built (`pnpm -r run build` from the repo root).

## Steps

1. Build the extension. From the repository root run
   `pnpm --filter drone-swarm-project run build`. This compiles the node and its
   web bundle.
2. Start it. Run `node drone-swarm-project/bin/drone-swarm-project`. It connects
   to the coordinator web port at `http://127.0.0.1:8080` by default. Point it
   elsewhere with the `DRONE_SWARM_PROJECT_COORDINATOR_URL` variable. Its data
   lives under `DRONE_SWARM_PROJECT_DATA_DIR` (default
   `~/.drone-agent/drone-swarm-project`).
3. Approve the node when needed. A local coordinator auto-approves a local
   caller. A remote coordinator needs a pre-approval token: run the node once
   with `--pre-approval-token-path <path>` to register against a remote
   coordinator. Ask the coordinator host for the token.
4. Open the board. In the coordinator web interface, open the `/board` route.
   The page shows the project dropdown.
5. Create a project. Choose `New Project…` and fill in the name, the beacon, and
   the working directory. The working directory must be a spawn root on the
   chosen beacon.
6. Add columns and cards. Every column has an `Add card` button at its bottom.
7. Add an automation. Set the transition pair: a `when` block with a `from` and
   a `to` column id (use `*` on one side for a wildcard), and a `then` block with
   `action: "launch-session"`, a `personaId`, and an optional `promptTemplate`
   like `Work on {{card.title}} ({{project.name}})`.
8. Set the speed limits. Set `maxConcurrentSessions` and `maxDailySessions`. The
   defaults are 1 and 12. Every matching move is queued; the limits control how
   fast the queue drains.

## Verify

- Open the board route in the coordinator web interface. The project and its
  columns show.
- Move a card across the automation's transition. A job appears in the queue
  list, then a session starts on the chosen beacon.
- Open the coordinator sessions view. The new session shows, and its persona is
  the one from the automation.
- Create a card as the agent. Enable card injection (it is on by default), start
  an agent session, and ask it to list the board. It can read and move cards.

## Common problems

- **The board does not appear in the web interface.** The node is not connected
  to the coordinator. Confirm the node started and reached the coordinator web
  port (8080 by default), and that the coordinator approved it.
- **A card move does not start a session.** The move did not match an automation,
  or the persona or working directory is wrong. Confirm the automation's `from`
  and `to` ids match the columns, and that the working directory is a spawn root.
- **Sessions start too slowly, or not at all.** A speed limit is holding the
  queue. Raise `maxConcurrentSessions` or `maxDailySessions`, or open the queue
  list in the settings panel and check for a stuck job.
