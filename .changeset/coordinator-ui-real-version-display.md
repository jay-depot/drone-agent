---
'drone-coordinator': patch
'drone-coordinator-ui': patch
---

The coordinator web UI sidebar now shows the running coordinator's real package version instead of a hardcoded string. `drone-coordinator` adds a `version` field to the `GET /health` payload, read once from its own manifest; `drone-coordinator-ui` renders that value in the sidebar footer and reads `/health` through one shared hook (the settings page now uses it too, and shows the version as well).
