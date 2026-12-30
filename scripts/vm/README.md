# scripts/vm

The resettable VM for out-of-box setup testing.

See [docs/agents/vm-testing.md](../../docs/agents/vm-testing.md) for the user
documentation, the commands, and the module layout.

Quick start:

```
sudo pacman -S qemu-base   # once, as the operator
pnpm vm:bake               # once
pnpm vm:up
pnpm vm:ssh bare
pnpm vm:reset
```
