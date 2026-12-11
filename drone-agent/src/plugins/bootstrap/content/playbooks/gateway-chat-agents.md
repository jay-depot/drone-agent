# Set up gateway chat agents

## What this gives you

A `drone-gateway` service that connects a chat platform to your swarm. When
someone posts in an assigned chat room or direct message, the gateway starts or
resumes an agent session and posts the answer back. You talk to your agents from
a chat app.

## What you need

- A running coordinator with its swarm port open (3456 by default).
- A chat platform account and credentials for a bot (Matrix today).
- The gateway built (`pnpm -r run build` from the repo root).
- A pre-approval token. The gateway always needs one when the coordinator uses
  HTTPS, which is the default. See step 5. The gateway does not use the
  coordinator web token.
- A session started with the `file` plugin, because step 2 calls `file__write`.
  Start the agent with `drone-agent --plugin bootstrap --plugin file`.

## Steps

1. Put the gateway on your PATH. From the repository root run
   `cd drone-gateway && npm link && cd ..`. This installs `drone-gateway` and
   the one-shot helper `drone-gateway-inject`.
2. Create the gateway config. Write `~/.drone-gateway/config.json` with the
   coordinator's swarm address, for example
   `{"coordinatorUrl": "https://127.0.0.1:3456"}`. Use the swarm port, the same
   one a beacon uses, and the `https://` scheme. Set `agentPath` to the full
   path of the `drone-agent` binary if it is not on the gateway's PATH. Ask the
   agent to write the file with `file__write`.
3. Create a platform adapter. Make the directory
   `~/.drone-gateway/adapters/<adapter-id>/` and write `adapter.json` there with
   the platform fields: `"id"`, `"type": "matrix"`, `"homeserverUrl"`,
   `"accessToken"`, `"userId"`, an optional `"rooms"` allowlist, and a
   `"dataPath"`. Set `dataPath` to keep conversation continuity.
4. Assign an agent to a conversation. Write
   `~/.drone-gateway/adapters/<adapter-id>/conversations/_default_.json`. The
   file must hold a `conversationId` field. Use `"*"` to catch every chat. Add a
   `controlSurfaces` array with one `persona-assignment` entry: a `personaId`
   and a `config` with `workingDir`. A file without `conversationId` is skipped
   with a warning in the log.
5. Give the gateway trust in the coordinator. Make a pre-approval token on the
   coordinator web page "Pre-approval tokens". Run
   `drone-gateway --pre-approval-token-path <token-file>`. This is a one-shot
   run: it registers, redeems the token, writes
   `<swarmExtension.dataDir>/coordinator-trust.json`, and exits. Start the
   gateway again after that. Do this even when the gateway is on the coordinator
   host: the gateway keeps no other copy of the coordinator certificate, and an
   HTTPS call with no pinned certificate is refused.
6. Start the gateway. Run `drone-gateway`. It loads `~/.drone-gateway/config.json`
   and starts each adapter.
7. Post a message in the assigned chat. The gateway starts an agent, and the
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
- **The gateway cannot reach the coordinator.** One of three causes. The
  `coordinatorUrl` is wrong. The coordinator swarm port (3456 by default) is not
  open. Or the gateway has no pinned coordinator certificate, in which case an
  HTTPS call fails with "HTTPS peer requires a pinned certificate". Run the
  pre-approval token step again.
- **No reply comes back after a long wait.** The coordinator did not start an
  agent. Check the gateway log and the coordinator log, and confirm the assigned
  persona exists in the swarm.
