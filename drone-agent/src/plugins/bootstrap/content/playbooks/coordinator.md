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
4. Keep the default scheme unless you have a reason to change it. The
   coordinator uses HTTPS by default, and a default beacon connects to it over
   HTTPS too. On a single trusted host you may start it with `--no-https`, but
   that also disables mTLS on the API; a beacon then needs
   `--no-coordinator-https`.
5. Configure it on a systemd host. Write a user-scoped systemd unit that runs
   `drone-coordinator`, then `systemctl --user enable --now <unit>`. Ask the
   agent to help you write the unit if you want.
6. Get the web token. Run `drone-coordinator --show-web-token` to read the
   current token, or `--generate-web-token` to make a new one. Keep it private.
   It opens the web interface only.
7. Make the beacon trust the coordinator. On this host, a beacon reads the
   coordinator certificate by itself. For a beacon on another host, open the
   "Pre-approval tokens" page in the web interface, make a token, and move the
   token file to that beacon host. Start that beacon with
   `--pre-approval-token-path <token-file>`.
8. Check the beacon list. Run `drone-coordinator list-beacons`. Each beacon
   shows its trust state. A beacon that redeemed a token shows as approved.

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
- **A beacon stays pending.** The beacon has no pinned coordinator certificate,
  so it has not confirmed the coordinator. Give it a pre-approval token, or run
  the coordinator on the same host as the beacon.
- **A beacon cannot connect.** Confirm the beacon's scheme matches the
  coordinator's. The coordinator defaults to HTTPS and a default beacon dials
  HTTPS, so the defaults match. A coordinator started with `--no-https` needs a
  beacon started with `--no-coordinator-https`. Confirm the port: 3456 is the
  default on both sides.
