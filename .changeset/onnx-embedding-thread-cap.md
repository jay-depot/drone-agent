---
'drone-beacon': patch
'drone-swarm-common': patch
---

Cap the ONNX embedding backend's CPU threads. The new
`embedding.onnx.threadFraction` config key sets the fraction of available CPU
cores the backend may use for intra-op parallelism. The default is 0.5. This
stops periodic embedding sweeps from using every core.
