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
   beacon, then start the coordinator. Decide the scheme; on a trusted network
   start the coordinator with `--no-https`.
2. Set up a beacon on each other machine. Follow the beacon playbook. Start each
   beacon with `--coordinator-host <coordinator-host> --coordinator-port 3456`,
   and add `--coordinator-https` only if the coordinator uses HTTPS.
3. Confirm the coordinator fingerprint on each beacon host. Run
   `drone-coordinator --show-fingerprint` on the coordinator host, then
   `drone-beacon --confirm-coordinator-fingerprint <fp>` on each beacon host.
4. Approve each beacon. On the coordinator host run
   `drone-coordinator list-beacons`, then
   `drone-coordinator --approve-beacon <id>` for each new one. Set
   `autoApproveBeacons` in the coordinator config file to skip this step on a
   trusted network.
5. Connect an agent to its beacon. On each machine start the agent with
   `--plugin swarm` and the local beacon URL, for example
   `drone-agent --plugin swarm --swarm.beacon-url http://127.0.0.1:3457`.
6. Add swarm-wide resources. Put a shared skill or persona in the coordinator
   (through its web interface) or in a beacon. Each beacon mirrors the coordinator
   copy down, and each agent sees it through its beacon.

## Verify

- Run `drone-coordinator list-beacons` on the coordinator host. Every beacon is
  listed and approved.
- Run `ss -tln` on each beacon host and look for port 3457.
- Check an agent's swarm status. It shows the beacon URL and the agent id.
- Create a shared skill on the coordinator. Confirm an agent on another machine
  can recall it a few minutes later (the beacon sync runs on an interval).

## Common problems

- **A beacon cannot connect to the coordinator.** The coordinator uses HTTPS by
  default and the beacon does not. Restart the coordinator with `--no-https`,
  or start the beacon with `--coordinator-https`.
- **A beacon tries the wrong coordinator port.** With `--coordinator-host` set
  and no port, the beacon uses 3458, but the coordinator listens on 3456. Pass
  `--coordinator-port 3456`.
- **A beacon stays pending.** You did not approve it. Run
  `drone-coordinator --approve-beacon <id>` on the coordinator host.
- **An agent shows no swarm resources.** The agent did not connect to its
  beacon. Confirm `/plugins` shows `swarm` enabled and the `swarm.beacon-url` is
  the local beacon.
