# Memory and the knowledge base

The swarm keeps what it learns. This page describes the three places memory
lives and how a session feeds them.

## Project memory

Project memory is a set of Markdown files in `<project>/.drone-agent/memory/`.
Each file is one memory entry: a title, optional frontmatter, and a body. The
agent reads and writes them with the `memory` plugin:

- `memory__manage` — store, recall, edit, or delete one entry.
- `memory__browse` — list or search entries.

The `memory` plugin is opt-in. Enable it with `--plugin memory` or in
`enabledPlugins`. Project memory is the right place for plans, decisions, and
facts that matter to one project.

## Swarm memory

Swarm memory is the shared knowledge that outlives one machine or one session.
It has two parts:

- **Shared resources.** Skills, personas, and stored memory entries. The
  coordinator holds the swarm-wide copy; each beacon mirrors it down; each agent
  reads it from its beacon.
- **The knowledge base (the wiki).** Pages built from past work and past
  sessions. The beacon indexes the wiki and answers a search from the asking
  agent.

An agent reaches swarm memory through its beacon. Enable the `swarm` plugin and
point the agent at the beacon; the rest is automatic.

## Knowledge-base sources

The knowledge base is filled from two sources:

1. **Direct edits.** You or the agent write and edit wiki pages. The `swarm`
   plugin exposes the wiki tools (`swarm__wiki_read`, `swarm__wiki_write`,
   `swarm__wiki_search`, and others).
2. **Memory ingest.** When a session ends on the coordinator host, a session-end
   action starts a headless "librarian" agent. The librarian reads the session
   transcript and writes what it learned into the wiki. Over time the swarm
   answers new questions from what earlier sessions learned.

Memory ingest is the opinionated pipeline. It needs the coordinator, a
`sessionEnd` trigger in the coordinator config, and the ingest scripts. The
memory-ingest playbook sets all of that up.

## What is indexed

The beacon builds a searchable index over the wiki. A workspace folder can also
feed the semantic search when its `search.paths[]` entry sets `ragSource: true`;
those file hits compete with wiki pages for the same result slots.
