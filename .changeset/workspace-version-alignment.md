---
'drone-common': patch
'drone-extension-ui-types': patch
---

Version bump only — no runtime changes. Both packages move to `0.1.2` so the workspace
carries a single release line; neither changed since `0.1.1` (they are leaf packages, so no
dependency cascade would otherwise reach them).
