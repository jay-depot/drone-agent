---
'drone-agent': patch
'drone-core': patch
---

drone-agent: close the holes in the tool-result size guard (ADR 310). The TUI now receives the capped result (the per-call event fires after the cap). A new `session.maxToolBatchTokensPercent` (default 30) caps one batch of parallel results. The cap is now unconditional (errors included) and applies on every append path. `file__glob` and `file__list` return relative paths, exclude `node_modules` and build output by default, and cap the list (`file.globMaxResults`, default 500). The render blocks now show summaries.
