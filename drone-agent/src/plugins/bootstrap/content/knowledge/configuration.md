# Configuration

drone-agent reads JSON config files. A file at a higher scope overrides a file
at a lower scope.

## Where the files live

| Scope   | Path                                 |
| ------- | ------------------------------------ |
| User    | `~/.drone-agent/config.json`         |
| Project | `<project>/.drone-agent/config.json` |

The active config is built from a built-in default, then the user file, then the
project file. The project file wins a conflict. The loader walks up from your
current directory, so a project config applies to every directory below it.

The beacon and the coordinator use their own files:

| Process           | Path                               |
| ----------------- | ---------------------------------- |
| drone-beacon      | `~/.drone-beacon/config.json`      |
| drone-coordinator | `~/.drone-coordinator/config.json` |

Those two programs read a config file only when you start them with
`--config-file <path>`. Command-line flags override values from the file.

## enabledPlugins

`enabledPlugins` is a map from plugin id to a boolean:

- `true` turns the plugin on.
- `false` turns the plugin off.
- an absent id means "no opinion" (the plugin's own default applies).

The map is merged key by key across scopes, so a project can add plugins on top
of your user config.

## Secrets

Do not put a secret in a config file. Put an environment variable name instead,
in the form `${ENV_VAR}`. For example:

```json
{
  "providers": {
    "openai": {
      "protocol": "openai",
      "apiKey": "${OPENAI_API_KEY}",
      "models": { "gpt-4o": {} }
    }
  }
}
```

drone-agent replaces `${OPENAI_API_KEY}` with the value of that variable when it
loads the file.

## The env file

The agent reads an env file at startup, before it loads the config, and sets
each variable into the process environment. The default path is
`~/.drone-agent/env`. The `--env-file <path>` flag overrides it.

The file holds one `KEY=VALUE` pair for each line. Blank lines and lines that
start with `#` are ignored. Matching quotes around a value are stripped.

```sh
# ~/.drone-agent/env
OPENAI_API_KEY=sk-...
```

A variable that is already set in your shell wins over the file, so an exported
variable is never overwritten. The first-run setup writes a cloud API key to
this file for you, so you do not need to export it by hand.

## Tools that write config

- `config__get` reads the active config and shows which layer each key came
  from.
- `config__set` writes one key, in the project scope by default or the user
  scope when asked. It accepts only known agent-config keys.
- `config__merge` merges an object into any JSON file. With
  `validate="server-config"` it checks the result against the server config
  schema and refuses a bad write.

A change takes effect on the next start of the process that reads the file.

## Server config keys

A beacon or coordinator config file accepts these top-level keys: `port`,
`host`, `webPort`, `webHost` (coordinator only), `dbPath`,
`autoApproveBeacons` (coordinator only), `sessionEnd`, `spawnRoots` (beacon
only), `embedding`, `ranking`, `wikiIndex` (beacon only), and `ca` (coordinator
only; it sets the client certificate lifetime for the swarm CA). An unknown key
is rejected at startup, and every problem is listed at once.
