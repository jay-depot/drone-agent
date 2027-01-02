# Set up a standalone agent

## What this gives you

A working `drone-agent` on one machine. You can start it in a terminal, give it
a task, and let it read and write your files. No beacon, no coordinator, no
network between processes.

## What you need

- Node.js 22 or higher.
- pnpm version 11 or higher.
- A C/C++ toolchain on Linux. See the `native-dependencies` reference item.
- One LLM: a local Ollama server, or an API key for OpenAI, Anthropic, or
  OpenRouter.

## Steps

1. Clone and build the workspace. Run `git clone
https://github.com/jay-depot/drone-agent.git`, then `cd drone-agent`, then
   `pnpm install && pnpm -r run build`.
2. Put the agent on your PATH. Run `cd drone-agent && npm link` from the
   repository root's `drone-agent` directory, then `cd ..`.
3. Start the agent once to configure a provider. Run `drone-agent`. When no
   user config exists, the first-run setup asks you for a provider and a model,
   and writes `~/.drone-agent/config.json`. Accept the local Ollama default if
   Ollama runs on this machine, or choose a cloud provider and paste its key.
   The wizard writes a cloud key to the env file, `~/.drone-agent/env`, so you
   do not need to export the variable by hand.
4. If you prefer to write the config by hand, create
   `~/.drone-agent/config.json` with a `providers` block and an `llm.active`
   entry. See the providers-and-models reference item for the shape. Store a
   cloud key as `${ENV_VAR}`, not as a literal secret, and put the value in
   `~/.drone-agent/env` (or export it in the shell that starts the agent).
5. Add the tools you want for a project. Start the agent in the project
   directory and enable plugins on the command line, for example
   `drone-agent --plugin git --plugin lsp`, or add them to
   `<project>/.drone-agent/config.json` under `enabledPlugins`.

## Verify

- Run `drone-agent --help`. It prints the usage without an error.
- Start `drone-agent`, then type `/plugins`. It lists the plugins and shows
  which are on.
- Ask the agent a question. It answers, which proves the provider and key work.
- Ask the agent to run `exec__run` with `ls`. It prints the files in the
  directory.

## Common problems

- **The agent starts but cannot reach a model.** The provider block or
  `llm.active` is wrong. Read it with `config__get`, or re-run the first-run
  setup after moving `~/.drone-agent/config.json` aside.
- **A cloud call fails with a credential error.** The `${ENV_VAR}` name is set
  in the config but the variable is empty in the shell that started the agent.
  Export it in the same shell, or start the agent from a shell that has it.
  Put the value in `~/.drone-agent/env` so every start reads it, or run the
  agent with `--env-file <path>` to point at another file.
- **A tool the agent needs is missing.** The plugin is off. Type `/plugins` to
  see the state, then enable it with `--plugin <id>` or in `enabledPlugins`.
- **The native build fails.** The package needs Python and a C/C++ compiler. Install your distribution's build tools. See the `native-dependencies` reference item.
