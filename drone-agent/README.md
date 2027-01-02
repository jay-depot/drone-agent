                   \   /
               \    | |    /
                 \ (o o) /
      ____________(#####)____________    #####\   ######\  /#####\  ##\  ##  #######
     /    /   /   )     (   \   \    \   ######\  #######  #######  ###  ##  #######
    (__/____/__/_(#######)_\__\____\__)  ##  \##  ##  \##  ##/ \##  ###\ ##  ##
      (   /    /  )     (  \    \   )    ##   ##  ##  /##  ##   ##  ##\# ##  #####
       \___/_____(#######)_____\___/     ##   ##  ######/  ##   ##  ## #\##  #####
                / (     ) \              ##  /##  #####\   ##\ /##  ## \###  ##
              /    (###)    \            ######/  ##  \#\  #######  ##  ###  #######
                    ( )                  #####/   ##   \#\ \#####/  ##  \##  #######
                     V
                     |

# DRONE-AGENT

This is the TUI for the `drone` coding agent. It is yet another "minimalist" coding agent running in yolo mode by default, built on TypeScript.

By default, drone-agent runs with a minimal built-in set so it can bootstrap a session, execute shell commands, and chat through Ollama.

## Plugins

The following built-in plugins are available. Most are opt-in and must be enabled in configuration:

- `bootstrap` - Session bootstrapping and initialization
- `beancounter` - Provider-reported token usage and cost (mid-panel widget)
- `compaction` - Context management and compaction
- `config` - Configuration management
- `echo` - Echo tool for testing
- `exec` - Shell execution
- `fetch` - HTTP requests
- `file` - File operations
- `focus` - Session focus management
- `git` - Git operations
- `lightpanda` - Browser automation
- `llm` - Generic LLM provider interface
- `log` - Session logging
- `lsp` - Language server protocol support
- `macros` - Macro expansion
- `mcp` - Model Context Protocol client
- `memory` - Project memory store
- `notepad` - Session notepad (included in system prompt)
- `ollama` - Ollama chat provider
- `anthropic` - Anthropic chat provider
- `openai` - OpenAI chat provider
- `openrouter` - OpenRouter chat provider
- `persona` - Persona management
- `persona-provider-project` - Project-level persona loading
- `persona-provider-user` - User-level persona loading
- `prompt-file` - Prompt file loading
- `search` - Code search (ripgrep)
- `self-improvement` - Self-improvement insights and principles
- `skill-provider-project` - Project-level skill loading
- `skill-provider-user` - User-level skill loading
- `skills` - Skill management
- `startup` - Runtime initialization
- `subagent` - Sub-agent execution
- `swarm` - Swarm coordination (connect to drone-beacon)
- `terminal` - Terminal emulator
- `todo` - Todo list management
- `utils` - Utility tools (arithmetic, text metrics)
- `wakelock` - Sleep inhibition (prevents idle suspend while a session is active)

## Installation

To install `drone-agent`, simply run:

```bash
npm install -g drone-agent
```

## Usage

To start `drone-agent`, simply run:

```bash
drone-agent
```

The first time you run `drone-agent`, it will probe for available LLM providers (Ollama, Anthropic, OpenAI, OpenRouter) and ask you how to connect. Accept the default (local) if you have Ollama running locally, or choose a cloud provider and enter an API key.

After that, `drone-agent` starts a session. To get setup help for a standalone agent, a beacon, a coordinator, memory ingest, a gateway, or a swarm project, start it with `drone-agent --plugin bootstrap` and ask the agent; the `bootstrap__list` and `bootstrap__read` tools give it the reference material and step-by-step playbooks.

## Configuration

`drone-agent` has a multi-level configuration system.

Project level configuration is stored in a `.drone-agent` directory in the root of your project. This is where you can specify which plugins to enable for this project, install custom plugins for this project, and configure project specific skills or memory stores.

User level configuration is stored in the user's home directory under `.drone-agent`. This is where you can specify global plugins that should be enabled for all projects, as well as any user specific skills or memory stores.

### LSP Plugin

The `lsp` plugin is opt-in. It is intended to make `drone-agent` behave more like an IDE client by maintaining language-server connections, collecting diagnostics, and exposing semantic queries to the model.

LSP tools available:

- `lsp__get_diagnostics` - Returns current diagnostics for the workspace or a specific file
- `lsp__inspect` - Returns hover information (type, documentation) and signature help for a symbol
- `lsp__go_to` - Resolves a definition, type definition, or implementation location for a symbol
- `lsp__find_references` - Finds references for a symbol
- `lsp__symbols` - Lists symbols in a file, or searches for symbols across the workspace
- `lsp__completion` - Returns completion suggestions
- `lsp__code_action` - Returns code actions (quick fixes, refactorings)
- `lsp__rename` - Renames a symbol across the workspace
- `lsp__formatting` - Returns whole-file formatting edits
- `lsp__call_hierarchy` - Returns callers (incoming) or callees (outgoing) of a symbol

The plugin ships specs for 14 language servers (TypeScript/JavaScript, Python, Rust, Go, Lua, Shell, YAML, JSON, Dockerfile, TOML, CSS, HTML, Svelte, PHP). Servers start lazily: servers you configure explicitly start when a root marker matches, and the built-in ambient specs start on demand when a matching file is touched.

**Project roots.** A project-oriented server (TypeScript, Python, Rust, Go, Lua, Svelte, PHP) serves one project. When you touch a file outside the launched directory, the plugin walks up from that file to the nearest directory holding one of the server's root markers (a `tsconfig.json`, `pyproject.toml`, `Cargo.toml`, and so on) and starts a server rooted there, so the server gets the right project model. Two projects get two separate servers. If no marker is found above the file, no server starts and the tool reports `No LSP project root found`. Ambient servers (Shell, YAML, JSON, Dockerfile, TOML, CSS, HTML) are per-file and always root at the launched directory.

If drone-agent spawns a language server itself, that server exits when drone-agent exits. If drone-agent connects to an externally managed server, it leaves that server running.

#### Auto-installing language servers

By default, the plugin tries to use a language server from your `PATH` and otherwise downloads a pinned copy into a per-user cache. The cache lives at:

- Linux: `$XDG_CACHE_HOME/drone-agent/lsp/` (defaults to `~/.cache/drone-agent/lsp/`)
- macOS: `~/Library/Caches/drone-agent/lsp/`
- Windows: `%LOCALAPPDATA%\\drone-agent\\lsp\\`

Override the cache root with `DRONE_AGENT_LSP_CACHE`. Delete that directory to reset.

Auto-install downloads the npm tarball for the server (currently `typescript-language-server@5.3.0`), verifies its sha512 integrity, extracts it, and invokes it via the running Node interpreter. The integrity digest is pinned in the plugin source, so the threat model matches a regular `npm install`.

Disable auto-install globally or per-server:

```json
{
  "lsp": {
    "autoInstall": false,
    "servers": {
      "typescript": {
        "autoInstall": true
      }
    }
  }
}
```

If auto-install is disabled and the server isn't on `PATH`, the runtime degrades to `status: "error"` with a clear `lastError`, identical to the pre–auto-install behavior. The server's resolution outcome (`installSource: "path" | "cache"` and `installStatus: "unused" | "cached" | "downloaded" | "failed"`) is recorded in the status log line so you can see what happened.

Example project config:

```json
{
  "enabledPlugins": { "lsp": true },
  "lsp": {
    "enabled": true,
    "diagnosticTokenBudget": 500,
    "requestTimeoutMs": 5000,
    "preferExternal": false,
    "servers": {
      "typescript": {
        "transport": "stdio",
        "language": "typescript",
        "command": "typescript-language-server",
        "args": ["--stdio"],
        "fileExtensions": [".ts", ".tsx", ".js", ".jsx"],
        "rootPatterns": ["tsconfig.json", "package.json"]
      }
    }
  }
}
```

You can also attach to an existing external server instead of spawning your own:

```json
{
  "enabledPlugins": { "lsp": true },
  "lsp": {
    "enabled": true,
    "preferExternal": true,
    "servers": {
      "typescript-external": {
        "transport": "tcp",
        "language": "typescript",
        "host": "127.0.0.1",
        "port": 6010,
        "fileExtensions": [".ts", ".tsx", ".js", ".jsx"]
      }
    }
  }
}
```

For the built-in TypeScript path, you can either install `typescript-language-server` somewhere on your `PATH` (the plugin will use it directly) or rely on auto-install (the default).

### MCP Plugin

The `mcp` plugin mounts capabilities from configured MCP servers directly into the tool list.

Mounted tool naming:

- MCP tools: `mcp__<serverId>__<toolName>`
- MCP helpers: `mcp__<serverId>__list` (lists resources, resource templates, or prompts) and `mcp__<serverId>__get` (reads a resource or fetches a prompt)
- Global status: `mcp__server_status`

MVP transport support:

- `stdio` (spawned by drone-agent)
- `streamable_http` (external endpoint)

If drone-agent spawns a stdio MCP server, it is shut down when drone-agent exits. External HTTP MCP servers are never lifecycle-managed by drone-agent.

Example stdio server config:

```json
{
  "mcp": {
    "enabled": true,
    "requestTimeoutMs": 10000,
    "servers": {
      "filesystem": {
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "${PWD}"]
      }
    }
  }
}
```

Example streamable HTTP server config with env interpolation:

```json
{
  "mcp": {
    "enabled": true,
    "servers": {
      "remote": {
        "transport": "streamable_http",
        "url": "${MCP_REMOTE_URL}",
        "headers": {
          "Authorization": "Bearer ${MCP_REMOTE_TOKEN}"
        }
      }
    }
  }
}
```

Any `${VAR_NAME}` references in MCP config are resolved from environment variables during config load.

### Tool-result size guard

Tool results are capped so one large result (or one batch of parallel results)
cannot overrun the context window or draw a huge block of text in the terminal.

- `session.maxToolResultTokensPercent` (default 15) caps one result before it is
  emitted to the TUI and before the session append. `0` disables it.
- `session.maxToolBatchTokensPercent` (default 30) caps one batch of parallel
  results at the session-append seam. `0` disables it.

`file__glob` and `file__list` exclude `node_modules`, `dist`, `build`, `.git`,
`coverage`, `*.tsbuildinfo`, and lockfiles by default, return relative paths, and
cap their row count. The cap is configurable:

```json
{
  "file": {
    "globMaxResults": 500,
    "listMaxResults": 500
  }
}
```

The `file__glob` and `file__list` tools accept a `maxResults` argument, which can
only lower the configured limit.

Hardening options now supported:

- Pagination guards: `maxListPages`, `maxListItems`
- Streamable HTTP compatibility mode: `compatibilityMode` (`strict` or `permissive`)
- Retry policy knobs: `retryCount`, `retryDelayMs`
- Per-server tool allowlists: `allowedTools`

Retry behavior is conservative:

- idempotent operations (`tools/list`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`) can retry
- `tools/call` does not retry by default to avoid duplicate side effects

Example with allowlist and pagination controls:

```json
{
  "mcp": {
    "enabled": true,
    "requestTimeoutMs": 10000,
    "retryCount": 1,
    "retryDelayMs": 200,
    "maxListPages": 25,
    "maxListItems": 500,
    "compatibilityMode": "strict",
    "servers": {
      "filesystem": {
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "${PWD}"],
        "allowedTools": ["read_file", "list_directory"],
        "maxListItems": 250
      },
      "remote": {
        "transport": "streamable_http",
        "url": "${MCP_REMOTE_URL}",
        "headers": {
          "Authorization": "Bearer ${MCP_REMOTE_TOKEN}"
        },
        "compatibilityMode": "permissive",
        "retryCount": 2,
        "retryDelayMs": 300
      }
    }
  }
}
```

## Swarm Mode

The longer-term plan is to support a distributed "swarm" mode, while keeping the default local runtime minimal and replaceable.

Status: Implemented.

The swarm mode includes:

- `drone-beacon`: host-local coordination for multiple drone instances, shared memory channels, and autonomous task scheduling.
- `drone-coordinator`: cross-host control plane for managing beacons across machines.
- swarm-level shared assets: shared skills, memories, and personas (without forcing shared plugin sets).

In that model, local and user config remain the base, with optional beacon/swarm overlays for collaboration use cases such as team-wide troubleshooting personas.

To use swarm mode, enable the `swarm` plugin in your configuration and ensure a `drone-beacon` instance is running.

## Native dependencies

The terminal plugin uses `node-pty`. On Linux, `node-pty` ships no prebuilt binary, so the install falls back to `node-gyp`, which needs Python and a C/C++ compiler. Linux users are highly recommended to have the C/C++ build tools for their distribution installed. The `node-pty` module loads lazily: the terminal plugin is optional, and the rest of `drone-agent` works without it. If the module is missing, the terminal plugin reports a clear error and the agent keeps running.

## License

MIT
