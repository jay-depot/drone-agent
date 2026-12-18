# LLM providers and models

drone-agent needs one large language model to work. You choose it in the
provider config.

## Protocols and providers

A **protocol** is a wire format. The built-in protocols are `ollama`, `openai`,
`openrouter`, `anthropic`, and `echo`. Each one ships as a plugin. Only the
`ollama` plugin is on by default; the others are opt-in. Turn one on with
`--plugin <protocol>` or with `enabledPlugins.<protocol>` in a config file. A
protocol plugin does nothing until a provider uses it.

A **provider** is your own entry in `config.providers`. It names a protocol and
gives the connection details, the parameters, and the models.

A **model** is a key under its provider. You select a model as
`<provider>/<model>`.

## The providers block

```json
{
  "providers": {
    "local": {
      "protocol": "ollama",
      "baseUrl": "http://127.0.0.1:11434",
      "models": {
        "llama3.1": {}
      }
    },
    "cloud": {
      "protocol": "openrouter",
      "apiKey": "${OPENROUTER_API_KEY}",
      "models": {
        "anthropic/claude-opus-4.8": { "hasVision": true }
      }
    }
  },
  "llm": {
    "active": "local/llama3.1"
  }
}
```

The key under `models` is the local id you use to select the model. It defaults
to the upstream id sent on the wire. You can set a different upstream id with
the `model` field.

## Choosing the active model

`llm.active` holds the selected model in the full `<provider>/<model>` form.
You can also choose at runtime with the `/model` command: bare `/model` lists
the models by provider, and `/model <id>` selects one.

## Adding a provider

1. Pick a protocol that matches your service (for example `openai` for any
   OpenAI-compatible endpoint).
2. Add an entry under `providers` with that `protocol`, the `baseUrl`, and an
   `apiKey` when the service needs one.
3. Add at least one model under `models`.
4. Point `llm.active` at `<provider>/<model>`.

You can ask the agent to do this for you with `config__set` or `config__merge`.
Store the key as `${ENV_VAR}`, never as a literal secret. The value usually
comes from the env file, `~/.drone-agent/env` (see the configuration reference
item).

## Model metadata

A model entry can carry optional metadata: `contextWindow`, `maxOutputTokens`,
`hasVision`, `supportsTools`, and `reasoningLevel`. When you do not set them,
drone-agent uses discovered values or built-in defaults. The context window
feeds the status-bar usage percentage; `/context` prints the resolved window and
where it came from.
