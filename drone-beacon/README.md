# drone-beacon

Local hub for drone swarm coordination. Each host in the swarm runs a beacon to manage local agent lifecycle and inter-drone communication.

## Overview

Drone Beacon is the host-local coordination layer for drone-agent when the swarm plugin is enabled. It provides:

- **Agent Lifecycle Management** - Spawn, track, and terminate drone-agent processes
- **Local State** - SQLite-backed storage for personas, skills, and memory
- **Coordinator Integration** - Syncs global personas/skills from the coordinator
- **Memory with TTL** - Key-value store with optional time-to-live for inter-agent communication
- **WebSocket Support** - Real-time communication with connected agents
- **Message Passing** - Agent-to-agent and channel-based messaging
- **Self-Improvement** - Beacon-scoped insights and principles tables
- **Knowledge Base** - LLM Wiki-style markdown pages on the beacon filesystem

## Quick Start

```bash
# Install dependencies
pnpm install

# Build
pnpm build

# Run
pnpm start
```

## Command-Line Options

| Option                      | Default                      | Description                                                                      |
| --------------------------- | ---------------------------- | -------------------------------------------------------------------------------- |
| `--port`                    | 3457                         | Port to listen on                                                                |
| `--host`                    | 127.0.0.1                    | Host to bind to                                                                  |
| `--config-dir`              | ~/.drone-beacon              | Configuration directory                                                          |
| `--config-file`             | -                            | Load settings from a JSON config file (flags override file values)               |
| `--db`                      | <config-dir>/drone-beacon.db | Path to SQLite database                                                          |
| `--coordinator-host`        | -                            | Coordinator host to connect to                                                   |
| `--coordinator-port`        | 3456                         | Port of the coordinator to connect to                                            |
| `--coordinator-https`       | true                         | Use HTTPS for the coordinator connection (disable with `--no-coordinator-https`) |
| `--pre-approval-token-path` | -                            | Redeem a coordinator pre-approval token at startup                               |
| `--https`                   | false                        | Enable HTTPS server (or set BEACON_HTTPS env)                                    |
| `--no-https`                | -                            | Disable HTTPS server (default)                                                   |
| `--id`                      | auto-generated               | Beacon ID                                                                        |
| `--name`                    | default-beacon               | Beacon name                                                                      |
| `--spawn-agent-path`        | drone-agent                  | Path to drone-agent binary                                                       |
| `--spawn-timeout-ms`        | 30000                        | Agent connection timeout (ms)                                                    |
| `--max-concurrent-spawns`   | 10                           | Max concurrent spawned agents                                                    |
| `--sync-interval-minutes`   | 5                            | Interval for periodic coordinator sync (minutes)                                 |
| `--rate-limit-max`          | 1000                         | Max requests per IP per window                                                   |
| `--rate-limit-window-ms`    | 60000                        | Rate limit window in milliseconds                                                |
| `--help`                    | -                            | Show help message                                                                |

## Configuration

`--config-file` loads a JSON config file (flags override file values). Alongside
the server keys, the beacon accepts a `wikiIndex` block that tunes the wiki
re-index schedule:

```json
{
  "wikiIndex": {
    "sweepIntervalMs": 300000,
    "pacingMs": 50,
    "writeReindexDebounceMs": 5000
  }
}
```

| Key                      | Default | Meaning                                                                                                                                         |
| ------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `sweepIntervalMs`        | 300000  | Interval between periodic wiki sweeps (ms). Each sweep lists the merged beacon + coordinator corpus and re-indexes only the pages that changed. |
| `pacingMs`               | 50      | Delay between coordinator page fetches inside one sweep (ms). Paces the sweep's request rate against the coordinator.                           |
| `writeReindexDebounceMs` | 5000    | Write bursts coalesce: repeated local wiki writes inside this window cause one re-index, not one per write.                                     |

The sweep skips unchanged pages **before** fetching them: a page whose id,
origin, and `updatedAt` still match the stored hash (salted with the embedding
fingerprint) is not downloaded. A sweep cannot overlap the previous sweep. After
the first full re-index, a steady-state sweep makes exactly one request (the
listing) when no page changed.

## API Endpoints

### Health

- `GET /health` - Health check

### Personas

- `POST /personas` - Create persona
- `GET /personas` - List all personas
- `GET /personas/:id` - Get persona
- `PUT /personas/:id` - Update persona
- `DELETE /personas/:id` - Delete persona

### Skills

- `POST /skills` - Create skill
- `GET /skills` - List all skills
- `GET /skills/:id` - Get skill
- `PUT /skills/:id` - Update skill
- `DELETE /skills/:id` - Delete skill

### Agent Sessions

- `POST /agents` - Register agent session
- `GET /agents` - List agents; `status` and `live` are derived from the live socket map
- `GET /agents/:id` - Get agent info (same derived `status`/`live`)
- `POST /agents/:id/heartbeat` - Agent heartbeat; upserts (recreates a reaped row)
- `DELETE /agents/:id` - Unregister agent

Agent liveness is derived at read time from the WebSocket socket map, so a dead
socket reports `disconnected` before its row is deleted. The stored `status`
column is written once at insert and left alone. A background reaper
(`agent-reaper.ts`, `AGENT_REAP_INTERVAL_MS = 60_000`, unref'd) deletes every row
that is neither socket-connected nor heartbeated within `HEARTBEAT_GRACE_MS`
(45 s), reusing the boot spawn-reconcile reachability rule. The heartbeat is an
upsert, so a live agent whose row was reaped reappears within one heartbeat
interval.

### Memory

- `POST /memory` - Create memory
- `GET /memory` - List memories (query: namespace, includeExpired)
- `GET /memory/:id` - Get memory by ID
- `GET /memory/key/:key` - Get memory by key (query: namespace)
- `PUT /memory/:id` - Update memory
- `DELETE /memory/:id` - Delete memory

### Messages

- `POST /messages` - Send a message (REST)
- `GET /messages` - List messages for an agent (query: agentId, unreadOnly)
- `GET /messages/:id` - Get single message
- `POST /messages/:id/read` - Mark message as read
- `GET /messages/channel/:channel` - List messages in a channel

### Spawn Management

- `POST /spawn` - Spawn new agent
- `GET /spawn` - List spawns (query: status)
- `GET /spawn/:spawnId` - Get spawn status
- `DELETE /spawn/:spawnId` - Terminate spawned agent

### Coordinator Sync

- `POST /sync` - Sync personas/skills from coordinator

### Config

- `GET /config` - List all config overrides
- `GET /config/:key` - Get specific config value
- `POST /config` - Set a config override
- `PUT /config/:key` - Update config override
- `DELETE /config/:key` - Remove config override

### Event Logs

- `GET /events` - List event logs (query: agentId, eventType, since, limit)
- `GET /events/:id` - Get specific event log

### Insights

- `POST /insights` - Create insight (query: ?scope=coordinator to proxy to coordinator)
- `GET /insights` - List insights (query: targetType, targetId, scope)
- `GET /insights/:id` - Get insight
- `DELETE /insights/:id` - Delete insight

### Principles

- `POST /principles` - Create principle (query: ?scope=coordinator to proxy to coordinator)
- `GET /principles` - List principles (query: targetType, targetId, scope)
- `GET /principles/:id` - Get principle
- `DELETE /principles/:id` - Delete principle

### Wiki

- `GET /wiki` - List all wiki pages (beacon + coordinator, scope-tagged)
- `GET /wiki/:pageId` - Get a specific wiki page (markdown + frontmatter)
- `PUT /wiki/:pageId` - Create or update a wiki page (query: ?scope=coordinator to proxy)
- `DELETE /wiki/:pageId` - Delete a wiki page (query: ?scope=coordinator to proxy)
- `GET /wiki/search?q=...` - Search wiki pages
- `GET /wiki/semantic-search?q=...` - Semantic (vector) search over the merged beacon + coordinator wiki corpus
- `POST /wiki/lint` - Trigger a lint pass (health-check the wiki)
- `POST /wiki/reindex` - Rebuild the vector index for the merged wiki

### Fragments

- `POST /fragments` - Upsert a stored prompt fragment (header/footer, targeted or broadcast)
- `GET /fragments` - List fragments (query: target)
- `DELETE /fragments/:id` - Delete a fragment

### Sessions

- `GET /sessions` - List swarm sessions (proxied to the coordinator; query forwards `exclude`)
- `GET /sessions/:id/transcript` - Readable transcript of a session (proxied to the coordinator)

### Coordinator Proxy

Read-through proxy routes to the coordinator, so agents can reach coordinator data without a second connection:

- `GET /coordinator/beacons` - List registered beacons
- `GET /coordinator/personas` · `GET /coordinator/skills` - Swarm-scoped personas and skills
- `GET /coordinator/personas/:id/skills` · `POST /coordinator/personas/:id/skills` - Persona-owned skills
- `GET /coordinator/trust` - Beacon trust entries
- `GET /coordinator/agents/location` - Agent location registry
- `POST /coordinator/spawn` - Spawn an agent via the coordinator

### WebSocket

Agents can connect via WebSocket for real-time communication. The WebSocket endpoint is at `/ws`:

```
ws://<host>:<port>/ws
```

Upon connection, agents should send a registration message:

```json
{
  "type": "register",
  "agentId": "agent-xxx",
  "personaId": "optional-persona-id"
}
```

## Architecture

```
┌─────────────────┐     ┌──────────────────┐
│  drone-agent    │────▶│   drone-beacon   │
│  (worker)       │◀────│   (port 3457)    │
└────────┬────────┘     └────────┬─────────┘
         │ WebSocket              │
         └────────────────────────┼─────────┘
                                  │
                                  │ HTTP
                                  ▼
                         ┌──────────────────┐
                         │ drone-coordinator│
                         │   (port 3456)    │
                         └──────────────────┘
```

## Dependencies

- **fastify** - HTTP server
- **@fastify/rate-limit** - Per-IP rate limiting
- **@fastify/websocket** - WebSocket support
- **ws** - WebSocket client for the coordinator reverse channel
- **better-sqlite3** - SQLite database
- **sqlite-vec** - Vector (KNN) extension for semantic search
- **web-tree-sitter** + **tree-sitter-&lt;lang&gt;** - Structure-aware chunking for the search index
- **minimatch** - Glob matching for search-path excludes
- **pino** - Logging
- **drone-core** - Shared core types
- **drone-swarm-common** - Shared TLS and wiki storage utilities

## Native dependencies

The beacon uses `better-sqlite3` and `sqlite-vec`. On some platforms these fall back to a source build, which needs a C/C++ toolchain. Linux users are highly recommended to have the C/C++ build tools for their distribution installed.

The tree-sitter grammars and `web-tree-sitter` load as WebAssembly and need no compiler.

The embedding backend (`onnx` or `ollama`) powers semantic search. The ONNX backend needs a glibc system and about 700 MB of disk space. If the backend fails to start, the beacon still starts and search is disabled. Set `embedding.enabled` to `false` to skip the setup entirely.

## License

MIT
