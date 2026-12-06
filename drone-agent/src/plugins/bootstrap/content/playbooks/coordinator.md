# Set up a coordinator

## What this gives you

A `drone-coordinator` running on this host, with its web interface. Several
beacons can connect to it, so agents on several machines share swarm-wide
skills, personas, and memory. You approve each beacon once.

## What you need

- A built workspace (`pnpm install && pnpm -r run build` from the repo root).
- A host that can be reached by the beacons. A VPS or a small always-on machine
  is a good choice.
- A beacon on the same host. The coordinator needs one.
- The `drone-beacon` binary on your PATH on this host.

## Steps

1. Put the coordinator on your PATH. From the repository root run
   `cd drone-coordinator && npm link && cd ..`.
2. Start a beacon on this host first. See the beacon playbook. The coordinator
   needs a running beacon on the same host.
3. Start the coordinator. Run `drone-coordinator`. It listens on port 3456 by
   default and serves the web interface on port 8080. Its files live under
   `~/.drone-coordinator/`.
4. Decide the scheme for a local, trusted network. The coordinator uses HTTPS by
   default. On a single trusted host, start it with `--no-https` so a local
   beacon can connect without TLS setup.
5. Configure it on a systemd host. Write a user-scoped systemd unit that runs
   `drone-coordinator`, then `systemctl --user enable --now <unit>`. Ask the
   agent to help you write the unit if you want.
6. Get the web token. Run `drone-coordinator --show-web-token` to read the
   current token, or `--generate-web-token` to make a new one. Keep it private.
7. Approve each beacon. When a new beacon connects, it waits as pending. Approve
   it with `drone-coordinator --approve-beacon <id>`, or from the web interface.
   Run `drone-coordinator list-beacons` to see the current beacons and their
   trust state.
8. Confirm the coordinator's TLS fingerprint on each beacon host. Run
   `drone-coordinator --show-fingerprint` here, then run
   `drone-beacon --confirm-coordinator-fingerprint <fp>` on the beacon host.

## Verify

- Run `ss -tln` and look for ports 3456 and 8080. Listening sockets prove the
  server is up.
- Open `http://127.0.0.1:8080` in a browser and enter the web token. The
  dashboard loads and shows the beacon.
- Run `drone-coordinator list-beacons`. The beacon is listed.
- Ask an agent on another host for its swarm status. It shows the coordinator
  behind its beacon.

## Common problems

- **The web interface does not load.** You did not enter the web token, or the
  token changed. Read it again with `drone-coordinator --show-web-token`.
- **A beacon stays pending.** You did not approve it. Run
  `drone-coordinator --approve-beacon <id>`.
- **A beacon cannot connect.** The coordinator uses HTTPS by default and the
  beacon does not. Restart the coordinator with `--no-https`, or start the
  beacon with `--coordinator-https`. Confirm the coordinator port: 3456 is the
  default.
