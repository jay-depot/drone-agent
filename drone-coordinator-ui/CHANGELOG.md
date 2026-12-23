# drone-coordinator-ui

## 0.1.2

### Patch Changes

- 7b8f57e: The coordinator web UI sidebar now shows the running coordinator's real package version instead of a hardcoded string. `drone-coordinator` adds a `version` field to the `GET /health` payload, read once from its own manifest; `drone-coordinator-ui` renders that value in the sidebar footer and reads `/health` through one shared hook (the settings page now uses it too, and shows the version as well).
- Updated dependencies [59bf544]
  - drone-common@0.1.2
  - drone-extension-ui-types@0.1.2

## 1.0.1

### Patch Changes

- Updated dependencies [0f310da]
- Updated dependencies
  - drone-common@0.1.1
  - drone-extension-ui-types@0.1.1
