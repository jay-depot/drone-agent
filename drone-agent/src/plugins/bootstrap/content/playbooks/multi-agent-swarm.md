# Set up a multi-agent swarm

## What this gives you

One swarm across more than one machine. Agents on every machine share
swarm-wide skills, personas, and memory, and can send messages to each other
across hosts. This playbook joins an agent, a beacon, and a coordinator into one
working swarm.

## What you need

- A built workspace on every machine (`pnpm install && pnpm -r run build`).
- One machine chosen as the coordinator host. A VPS or a small always-on machine
  is a good choice. It needs a beacon too.
- The other machines are beacon hosts.
- A way for the machines to reach each other (for example Tailscale).

## Steps

1. Set up the coordinator host first. Follow the coordinator playbook on that
   machine: put `drone-coordinator` and `drone-beacon` on the PATH, start a
   beacon, then start the coordinator. Keep the default HTTPS scheme.
2. Set up a beacon on each other machine. Follow the beacon playbook. Start each
   beacon with `--coordinator-host <coordinator-host>`. It dials the coordinator
   over HTTPS on port 3456 by default, matching a default coordinator.
3. Give each beacon trust in the coordinator. On the coordinator host, open the
   "Pre-approval tokens" page and make one token for each beacon host. Move each
   token file to its beacon host and start the beacon with
   `--pre-approval-token-path <token-file>`. Redemption pins the certificate and
   approves the beacon.
4. Check the beacon list. On the coordinator host run
   `drone-coordinator list-beacons`. Each beacon shows as approved. To skip this
   step on a trusted network, set `autoApproveBeacons: true` in the coordinator
   config file.
5. Connect an agent to its beacon. On each machine start the agent with
   `drone-agent --plugin swarm --plugin persona --beacon-host 127.0.0.1 --beacon-port 3457`.
6. Add swarm-wide resources. Put a shared skill or persona in the coordinator
   (through its web interface) or in a beacon. Each beacon mirrors the coordinator
   copy down, and each agent sees it through its beacon.

## Verify

- Run `drone-coordinator list-beacons` on the coordinator host. Every beacon is
  listed and approved.
- Run `ss -tln` on each beacon host and look for port 3457.
- Open an agent's swarm status. It shows the beacon address and the agent id.
- Create a shared skill on the coordinator. Confirm an agent on another machine
  can recall it a few minutes later (the beacon sync runs on an interval).

## Common problems

- **A beacon stays pending.** The beacon has no pinned coordinator certificate.
  Give it a pre-approval token.
- **An agent shows no swarm resources.** The agent did not connect to its
  beacon. Confirm `/plugins` shows `swarm` on, and confirm `--beacon-host` and
  `--beacon-port` name the local beacon.
