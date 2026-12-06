# Set up gateway chat agents

## What this gives you

A `drone-gateway` service that connects a chat platform to your swarm. When
someone posts in an assigned chat room or direct message, the gateway starts or
resumes an agent session and posts the answer back. You talk to your agents from
a chat app.

## What you need

- A running coordinator (see the coordinator playbook) and its web token.
- A chat platform account and credentials for a bot (Matrix today).
- The gateway built (`pnpm -r run build` from the repo root).

## Steps

1. Put the gateway on your PATH. From the repository root run
   `cd drone-gateway && npm link && cd ..`. This installs `drone-gateway` and
   the one-shot helper `drone-gateway-inject`.
2. Create the gateway config. Write `~/.drone-gateway/config.json` with the
   coordinator URL:
   `{"coordinatorUrl": "http://127.0.0.1:3456"}`. Set `agentPath` to the full
   path of the `drone-agent` binary if it is not on the gateway's PATH. Ask the
   agent to write the file with `file__write`.
3. Create a platform adapter. Make the directory
   `~/.drone-gateway/adapters/<adapter-id>/` and write `adapter.json` there with
   the platform fields: `"id"`, `"type": "matrix"`, `"homeserverUrl"`,
   `"accessToken"`, `"userId"`, an optional `"rooms"` allowlist, and a
   `"dataPath"`. Set `dataPath` to keep conversation continuity.
4. Assign an agent to a conversation. Write
   `~/.drone-gateway/adapters/<adapter-id>/conversations/<conv-id>.json` with a
   `controlSurfaces` array holding one `persona-assignment` entry: a
   `"personaId"` and a `config` with `"workingDir"`. Use `"*"` as the
   conversation id for a wildcard that catches every chat.
5. Start the gateway. Run `drone-gateway`. It loads `~/.drone-gateway/config.json`
   and starts each adapter.
6. Post a message in the assigned chat. The gateway starts an agent, and the
   agent's reply appears in the chat.

## Verify

- Read the gateway log at startup. It lists each adapter it started and the
  control surfaces it registered.
- Post a message in the assigned room. A reply arrives, which proves the whole
  path (chat → gateway → agent → chat) works.
- Check the coordinator web interface. The new session shows in the swarm.

## Common problems

- **The gateway starts but ignores a room.** No conversation matches the room
  and no wildcard `*` conversation exists. Add a `conversations/*.json` entry
  for the room, or add a `*` entry.
- **The agent cannot reach the coordinator.** The `coordinatorUrl` is wrong, or
  the coordinator web port is not open. Confirm the coordinator listens on port
  8080 (its web port) and on 3456 (its primary port).
- **No reply comes back after a long wait.** The coordinator did not start an
  agent. Check the gateway log and the coordinator log, and confirm the assigned
  persona exists in the swarm.
