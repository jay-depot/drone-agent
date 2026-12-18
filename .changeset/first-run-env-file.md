---
'drone-agent': patch
---

drone-agent: first-run setup now saves a cloud API key to an env file (`~/.drone-agent/env`, override with `--env-file <path>`), which the agent loads at startup before it parses the config. Before this change the key was written nowhere, so the next launch failed with "references unset environment variable". The config file keeps the `${VAR}` template and stays shareable. (ADR 327)
