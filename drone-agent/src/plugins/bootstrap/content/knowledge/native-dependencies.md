# Native dependencies

Some drone packages ship a native module. A native module is code compiled for
the machine, not plain JavaScript. This page says what each package needs, and
what happens when a requirement is absent.

## Build tools

Two packages can need a compiler at install time:

- **better-sqlite3** — used by the beacon, the coordinator, and the gateway.
- **node-pty** — used by the agent's terminal plugin.

Both try to install a prebuilt binary first. When no prebuilt binary matches
the platform, the install falls back to a source build. A source build needs
Python and a C/C++ compiler.

Linux users are highly recommended to have the C/C++ build tools for their
distribution installed. A typical command is:

- Debian and Ubuntu: `sudo apt install build-essential python3`
- Fedora and RHEL: `sudo dnf groupinstall "Development Tools"`
- Arch: `sudo pacman -S base-devel python`

## WebAssembly packages

The tree-sitter grammars (`tree-sitter-c`, `tree-sitter-typescript`, and the
others) and `web-tree-sitter` load as WebAssembly. WebAssembly needs no
compiler. These packages install from plain files on every platform.

## Embedding

The beacon's semantic search needs an embedding backend. There are two:

- **`onnx`** (default) — runs the model in-process. It needs a glibc system
  and about 700 MB of disk space for the model and the runtime.
- **`ollama`** — uses a local Ollama server instead. It needs a running Ollama
  server and no extra disk space in the beacon.

When the backend fails to start, the beacon still starts. Search is disabled
until a backend works. Set `embedding.enabled` to `false` in the beacon config
to skip the setup and hide the warning.

## Search behavior

Semantic search needs the embedding provider. When no provider is available,
the search routes on the beacon return HTTP 503 with the message "No embedding
provider available". The rest of the beacon keeps working.
