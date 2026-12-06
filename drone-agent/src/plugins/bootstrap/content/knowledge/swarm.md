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

A coordinator does not trust a beacon at once. When a new beacon connects, the
coordinator puts it in a pending list. You approve it from the coordinator web
interface or with `drone-coordinator --approve-beacon <id>`. The first
connection also exchanges TLS fingerprints; you confirm the coordinator's
fingerprint once, on the beacon host, with
`drone-beacon --confirm-coordinator-fingerprint <fp>`. The coordinator can also
auto-approve beacons when you set `autoApproveBeacons` in its config file.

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
