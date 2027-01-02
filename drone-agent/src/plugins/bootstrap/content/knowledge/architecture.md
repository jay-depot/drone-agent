# The four processes

The software is four programs. They run on one host or spread across several
hosts. This page explains what each one does and where it runs.

## drone-agent

The coding agent. It reads and writes files, runs commands, and holds a
conversation with you in a terminal. It runs wherever you work: your laptop, a
server, or a container. It is the only process that talks to the LLM.

## drone-beacon

A local hub for the agents on one host. It serves shared resources to those
agents and keeps a shared memory store. It also relays messages between agents
that run on the same host or on the same network.

A beacon can run by itself. If you give it the address of a coordinator, it
also connects out to that coordinator and mirrors swarm resources.

One beacon gives you: shared skills and personas for one host, a shared memory
store, and a message channel between local agents.

## drone-coordinator

The swarm-wide hub. It connects several beacons into one swarm. It relays
messages across beacons, holds the swarm-wide skills, personas and memory, and
serves the shared knowledge base (the wiki).

The coordinator also runs a web interface where you can watch the agents in the
swarm, approve new beacons, and edit swarm resources.

The coordinator needs a beacon on the same host. It is not reachable from
agents directly; the agent reaches it through its beacon.

## drone-gateway

A bridge to chat platforms. You connect it to a chat platform (for example
Matrix). When a message arrives in an assigned chat, the gateway starts or
resumes an agent session to answer it. The gateway is a separate program. It
connects to the coordinator as an extension node, over the coordinator's swarm
port (3456 by default), the same port a beacon uses. It proves its identity with
a client certificate, so it needs no shared secret and no password. The gateway
keeps no copy of the coordinator certificate by itself. Run it once with a
pre-approval token to pin the certificate and approve it. Do this on every host,
including the coordinator host.

## What runs where

| Process           | Where it runs                            | Needs                       |
| ----------------- | ---------------------------------------- | --------------------------- |
| drone-agent       | Your machine                             | An LLM provider             |
| drone-beacon      | One host; usually a service on that host | Nothing, or a coordinator   |
| drone-coordinator | The coordinator host; usually a service  | A beacon on the same host   |
| drone-gateway     | Any host that can reach the coordinator  | A coordinator and its token |

## Data flow

A session runs on an agent. When it ends, the agent tells its beacon. The
beacon forwards the end to the coordinator. The coordinator publishes an event
and can run a session-end action, such as starting the memory ingest. Resources
flow the other way: the coordinator holds swarm skills, personas and memory,
and every beacon pulls a copy, so each agent sees them through its beacon.
