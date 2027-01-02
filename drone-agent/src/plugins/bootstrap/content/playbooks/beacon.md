# Set up a beacon

## What this gives you

A `drone-beacon` running on this host. Agents on this host can share skills,
personas, and memory, and can send messages to each other. The beacon works
alone; a coordinator is optional.

## What you need

- A built workspace (`pnpm install && pnpm -r run build` from the repo root).
- A host that stays up, or a terminal where you can leave the beacon running.
- A C/C++ toolchain on Linux. See the `native-dependencies` reference item.
- Optional: the address of a coordinator, if you want swarm-wide resources.

## Steps

1. Put the beacon on your PATH. From the repository root run `cd drone-beacon &&
npm link && cd ..`.
2. Start the beacon. Run `drone-beacon`. It listens on port 3457 by default and
   keeps its files under `~/.drone-beacon/`.
3. Configure it on a systemd host. Write a user-scoped systemd unit that runs
   `drone-beacon`, then `systemctl --user enable --now <unit>`. Ask the agent to
   help you write the unit if you want.
4. Connect a coordinator, when you have one. Start the beacon with
   `--coordinator-host <coordinator-host>`. The beacon dials the coordinator
   on port 3456 over HTTPS. Those are the coordinator defaults, so no other flag
   is needed. Add `--no-coordinator-https` only if the coordinator runs with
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

## Verify

- Run `ss -tln` and look for the beacon's port (3457 by default). A listening
  socket proves the beacon is up.
- Run `curl http://127.0.0.1:3457/health` (or the beacon's health route). A 200
  response proves the HTTP server answers.
- Start the agent with `--plugin swarm --plugin persona` and type `/plugins`.
  The `swarm` plugin shows as enabled.
- Look at the agent's swarm status line. It shows the beacon address and the
  agent id after the beacon answers.

## Common problems

- **An agent shows no swarm resources.** The beacon is up but the agent has not
  connected, or the swarm plugin is off. Confirm `/plugins` shows `swarm`
  enabled, and give the agent the correct beacon URL.
- **The native build fails.** The package needs Python and a C/C++ compiler. Install your distribution's build tools. See the `native-dependencies` reference item.
