# What drone-agent is

drone-agent is a coding agent that runs on your machine. It talks to a large
language model (LLM), calls tools, and edits your files. You talk to it in a
terminal.

## What it is and is not

Out of the box, drone-agent does almost nothing. It has a small set of tools
and no plugins except the ones that must always run. You add capability on
purpose, one plugin at a time. The agent can help you do that: ask it to enable
a plugin, to write a config entry, or to set up the rest of the software.

drone-agent is the smallest part of a larger system. By itself it is a coding
agent for one person on one machine. When you connect several processes, it
becomes part of a swarm.

## The processes

The software comes as separate programs. Each one is a process you start on a
host:

- **drone-agent** — the coding agent. You run it, or a service runs it for you.
- **drone-beacon** — a local hub. It serves shared resources to the agents on
  one host and can reach a coordinator.
- **drone-coordinator** — a swarm-wide hub. It connects several beacons and
  serves the swarm knowledge base from one place.
- **drone-gateway** — a bridge to chat platforms. It turns a chat conversation
  into an agent session.

A beacon works alone. A coordinator works alone only if a beacon runs on the
same host. A gateway needs a coordinator.

## Which parts you need

Pick the smallest set that matches your goal:

- **Run one agent on one machine.** You need only drone-agent. See the
  standalone-agent playbook.
- **Share skills, personas and memory between agents on one machine.** Add
  drone-beacon. See the beacon playbook.
- **Connect several machines into one swarm.** Add drone-coordinator. See the
  coordinator and multi-agent-swarm playbooks.
- **Keep a searchable record of every session.** Add memory ingest on the
  coordinator host. See the memory-ingest playbook.
- **Use the agent from a chat app.** Add drone-gateway. See the
  gateway-chat-agents playbook.
- **Run work from a kanban board.** Add the swarm project extension. See the
  swarm-project playbook.

Each playbook names the parts you need and the exact steps. Ask the agent to
read one when you are ready.
