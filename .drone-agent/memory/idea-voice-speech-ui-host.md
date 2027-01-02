---
key: idea-voice-speech-ui-host
tags:
  - idea
  - voice
  - host
  - gateway
  - architecture
created: 2027-01-02T06:29:44.865Z
updated: 2027-01-02T06:31:34.641Z
---

# Idea: drone-agent as the "brain" for a voice/speech UI

Status: idea (not planned). No speech/audio code exists in the tree today (grep for speech/voice/TTS/STT/audio/wake-word returns only unrelated hits; ADR 326 D6 explicitly keeps `m.audio` as "the caption string").

## The key fact: the agent is already headless-capable

`drone-agent` has four hosts, all consuming `DroneConversationEvent` (`drone-core/src/session-types.ts:291`) and injecting turns via `sendUserMessage`/`submitUserMessage`:

- Ink TUI (`src/tui/`)
- readline interactive loop (`runInteractiveLoop`)
- NDJSON stdin/stdout listen mode (`runJsonListenMode`, `drone-agent/src/interactive.ts:317`) — `--output-json` WITHOUT `--once`; reads `{type:'chat', message, systemReminder?, images?}` from stdin, streams `OutputEvent` NDJSON (`drone-agent/src/output-handlers.ts:9`) on stdout, `turnComplete` ends a turn.
- swarm WS listen mode (`runSwarmListenMode`, `interactive.ts:519`).

So a voice tool is a fifth host, not a new agent capability. The audio device, STT, and TTS live entirely in the host; the agent stays headless.

## Two integration shapes

1. **Dedicated voice host process** (recommended). Mirror `LocalSpawnBackend` (`drone-gateway/src/local-spawn-backend.ts:33`): spawn `drone-agent --output-json`, write `{type:'chat'}` per utterance, read NDJSON. Per-session persona via `--persona`. Session continuity via portable-context `exportContext`/`importContext` (NDJSON control commands) or the `checkpoint` plugin.
2. **New gateway service adapter + control surface.** `DroneServiceAdapter` (`drone-gateway/src/types.ts:8`) owns conversation routing; `DroneControlSurface` (`types.ts:120`) is per-conversation behavior; `persona-assignment` (`surfaces/persona-assignment.ts`) already handles speaker tagging, batching, idle timeout, `<<NO_RESPONSE>>` (`chat-format.ts:5`). BUT the adapter interface is one-way `sendMessage(text): Promise<string>` returning after a single blob (`types.ts:20`) — it does not express streaming or barge-in, so a voice adapter would strain the contract. Better as a host.

## Hack-it-together recipe (the realistic "from what's already here" path)

The glue seam is NDJSON listen mode: `drone-agent --output-json` WITHOUT `--once` = `runJsonListenMode` (`drone-agent/src/interactive.ts:317`). Long-lived child: reads `{type:'chat',message,...}` on stdin, streams `OutputEvent` NDJSON on stdout, `turnComplete` ends a turn. STT/TTS/wake-word are host-side glue.

Coffee-tier options, cheapest first:

- **Recipe A (one-shot)**: `echo '{"type":"kickoff","task":...}' | drone-agent --once --output-json`, then speak the last `assistantMessage`. No memory between utterances. `drone-gateway-inject run-agent` (`drone-gateway/src/inject/spawn-once.ts:42`) is this pattern already written.
- **Recipe B (persistent, the sweet spot)**: ~60-line script mirroring `LocalSpawnBackend` (`drone-gateway/src/local-spawn-backend.ts:33`) — spawn `drone-agent --output-json --persona X`, keep stdin open, write chat events, read NDJSON. Persona memory persists. Cross-boot continuity via `exportContext`/`importContext` control commands on the same stdin. **Never touches agent source.**
- **Recipe C (gateway)**: run `drone-gateway` with a `discard`/`swarm-console` surface; voice script uses `drone-gateway-inject inject-message` (`src/inject/commands.ts:122`) or `POST /inject` (`src/control-api/server.ts`). More parts, zero protocol code.

### Sharp edges found (2027-01-02)

1. **NDJSON listen loop is turn-serial** (`interactive.ts:351-511`): `for await (line of rl) { await sendUserMessage(...) }`. A second `chat` line written mid-turn QUEUES on stdin, runs after the current turn — that is NOT barge-in. Mid-turn interruption is not exposed as an InputEvent; the `/steer` path exists only via the swarm `submitUserMessage` route (ADR 198). Real barge-in = accept queue-behind, or SIGINT the child (cancels AND closes the loop → restart), or patch in a steer input event. Corroborated by swarm wiki `session-agent-1794160380565`: stdin takes "four event types and only `chat` (+ `kickoff`) starts a turn; there is no wake/nudge/synthetic input kind"; `_runtime.submitUserMessage` lives at `plugin-engine.ts:1251` but "nothing in the stdin or extension frame vocabulary reaches it" — the sole producer is the swarm plugin's `userMessage` WS handler.
2. **Token deltas are NOT forwarded by `runJsonListenMode` — BY DESIGN.** `assistantMessageDelta`/`reasoningDelta`/`streamReset` exist in `DroneConversationEvent` (`drone-core/src/session-types.ts:291`) but the listen host's switch (`interactive.ts:436`) has no cases for them. ADR 293 scoped token streaming to the TUI only — "console, NDJSON and plugin hooks ignore the new kinds; wire format unchanged" (corroborated by swarm wiki `session-agent-1796527303254`). So NDJSON is per-MESSAGE granularity, not per-token. Sentence-streaming TTS needs a patch to that switch, but that reopens ADR 293's scope decision and changes the wire format the ADR promised to leave alone.
3. **Possible duplicate `assistantMessage`.** The per-call handler emits it from events, AND the loop emits the final `response` as another `assistantMessage` (`interactive.ts:505`). Dedupe on `turnComplete` or take the last.
4. **Elicitation is unwired in JSON listen mode.** Workflows ask via `DroneElicitation` (`drone-core/src/plugin-system.ts:310`); the only non-TUI impl is readline (`drone-agent/src/elicitation.ts`). Elicitation-triggering workflows will block on a missing TTY.

External glue picks: STT whisper.cpp `stream` / `whisper` CLI; TTS piper / edge-tts; wake-word openWakeWord or Porcupine; VAD silero.

## Why it fits

Personas are the persistent identity layer (`design-draft.md`), so a voice "character" gets stable personality + memory + skills across utterances; the swarm adds shared knowledge. This is the differentiated part vs. a bare STT→LLM→TTS loop.
