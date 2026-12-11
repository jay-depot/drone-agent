# Plugins

Everything in drone-agent is a plugin. A plugin adds tools, prompt text, slash
commands, workflows, or an API that another plugin can use.

## What a plugin is

A plugin registers one or more of these:

- **Tools** the model can call. A tool name is `<plugin>__<tool>`, for example
  `file__read`.
- **Prompt fragments** added to the system prompt.
- **Slash commands** you type, for example `/persona`.
- **Workflows** — multi-step question-and-answer flows.
- **A capability** other plugins consume, for example the LLM broker.

Some plugins depend on another plugin. The engine turns a plugin on only when
its dependencies are on.

## Default on, or opt-in

Each plugin has a default:

- A **default-enabled** plugin is on in a plain session. Examples: `config`,
  `llm`, `exec`, `macros`, `mcp`, `ollama`, `startup`.
- An **opt-in** plugin is off until you enable it. Examples: `bootstrap`,
  `cron`, `git`, `lsp`, `memory`, `skills`, `swarm`, `beancounter`.

Of the protocol plugins, only `ollama` is on by default. `openai`, `anthropic`,
`openrouter` and `echo` are opt-in. The first-run setup turns on the protocol
plugin that you select.

`search`, `file`, and a few data plugins are opt-in as well; enable the ones you
need.

## How to enable a plugin

Three ways:

1. **For one session.** Start drone-agent with `--plugin <id>`. Repeat the flag
   for more than one.
2. **In config.** Add the id to `enabledPlugins` in the project file
   (`<project>/.drone-agent/config.json`) or the user file
   (`~/.drone-agent/config.json`). Set `true` to turn it on.
3. **From a session, for the next start.** Ask the agent to write the entry. The
   agent calls `config__set` with the key `enabledPlugins.<id>` and the value
   `true`. The plugin is on at the next start of the agent. No tool can turn a
   plugin on in the running session.

The `--plugin` flag overrides a config `false`.

## How to see what is enabled

- **In a session.** Type `/plugins`. It lists the plugins with their state.
- **From config.** Read `enabledPlugins` with `config__get`.
- **For tools.** Type `/tools` to see the tools the model can call now.

## Writing your own plugin

A plugin is a TypeScript module that exports a `DronePlugin` with a
`register(registration)` function. Ask the agent to help you write one. It can
write the file and add the plugin to a config scope. You start the agent again
to load it.
