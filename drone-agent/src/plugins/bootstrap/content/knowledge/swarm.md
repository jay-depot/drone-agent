# Swarm concepts

A swarm is several drone-agent processes that share skills, personas, and
memory. Three roles make up a swarm: the agent, the beacon, and the
coordinator. A gateway is an optional way in.

## The roles

- **Agent.** drone-agent itself. It does the work and talks to the LLM.
- **Beacon.** A local hub on one host. It serves shared skills and personas to
  the agents on that host, keeps a shared memory store, and carries messages
  between local agents. It can reach a coordinator.
- **Coordinator.** The swarm-wide hub. It joins several beacons into one swarm,
  holds the swarm-wide skills, personas, and memory, and serves the shared
  knowledge base (the wiki). It gives you a web interface to watch agents and
  approve beacons.
- **Gateway.** A bridge from a chat platform to the swarm. A chat message
  becomes an agent session.

## How an agent joins a swarm

An agent joins a swarm through a beacon. Enable the `swarm` plugin and give the
agent the beacon address. The agent tells the beacon who it is, and the beacon
records it. If the beacon is not reachable, the agent keeps retrying — swarm
features stay empty until the beacon answers, and the rest of the agent works
normally.

From then on:

- The agent sees the skills and personas the beacon serves.
- The agent can send messages to other agents through the beacon.
- Sessions the agent runs are visible to the swarm.

The beacon reaches the coordinator on its own. The agent does not talk to the
coordinator directly.

## Trust and approval

The beacon must trust the coordinator before it sends swarm data. The beacon
pins the coordinator's TLS certificate. There are two ways to get the pin.

**The coordinator is on the same host.** Point the beacon at the loopback
address, for example `--coordinator-host 127.0.0.1`. The beacon then reads
`~/.drone-coordinator/coordinator-cert.pem` at startup and pins it. It saves the
pin in `~/.drone-beacon/coordinator-trust.json` and uses it again at the next
start. A beacon given the host's own network address does not read the file, so
use a pre-approval token in that case.

**The coordinator is on another host.** Use a pre-approval token. Open the
coordinator web interface and go to the "Pre-approval tokens" page. Make a
token and save the token file on the beacon host. Start the beacon with
`--pre-approval-token-path <token-file>`. The beacon registers, redeems the
token, and pins the certificate. Then it can sync.

Redemption approves the beacon. You do not approve it a second time. The
coordinator can also approve new beacons automatically when you set
`autoApproveBeacons: true` in its config file. Use that only on a trusted
network.

## What swarm memory means

Swarm memory is the shared knowledge that outlives one session or one agent.
It has two parts:

- **Shared resources.** Skills, personas, and stored memory entries. The
  coordinator holds the swarm-wide copy; each beacon mirrors it down, and each
  agent reads it from its beacon.
- **The knowledge base (the wiki).** Pages distilled from past sessions. The
  beacon builds a searchable index over the wiki and answers a search from the
  asking agent.

Memory ingest fills the knowledge base. When a session ends on the coordinator
host, a session-end action can start a headless "librarian" agent that reads
the session and writes what it learned into the wiki. Over time the swarm
answers new questions from what it learned before.
