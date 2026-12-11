---
key: plan-seed-bootstrap-kb-expansions
tags:
  - plan-seed
  - bootstrap
  - knowledge-base
  - playbooks
  - beta
  - documentation
created: 2026-12-11T19:41:53.764Z
updated: 2026-12-11T19:41:53.764Z
---

# Plan Seed: Bootstrap Knowledge Base Expansions

## Status

SEED. Not ready for hand-off. It needs a design decision on the item list first.

Do not start this work until `plan-bootstrap-content-truth-fixes` is complete. It corrects the content that this seed would add to.

## Goal

Add the knowledge base items that a new user needs and does not have. The current 18 items cover the shape of the software and the seven setup tasks. They do not explain four subjects well enough.

## Why

A read-only review of the content on 2026-12-11 found these gaps. They are omissions, not deliberate scope choices. The content names each subject in one line and never explains it.

| Subject                       | What exists now                                                                                                    | What is missing                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skills and personas           | Named in `knowledge/swarm.md:8-16` and `knowledge/memory.md`. `knowledge/plugins.md` mentions `/persona` once.     | What a skill and a persona are. Scopes and precedence. How to make one. How to share one between agents. The difference between a skill and a project-memory entry.                          |
| Trust and networking          | `knowledge/swarm.md` explains trust. `knowledge/troubleshooting.md` gives a diagnosis method.                      | One page that puts ports, schemes, certificates and approval together. Which port serves what. Which link uses mTLS and which uses plain HTTP. How a multi-host setup gets its certificates. |
| Embeddings and search         | `knowledge/native-dependencies.md:33-49` gives the overview. `knowledge/memory.md:52-56` explains what is indexed. | A playbook that sets a backend up and proves that it works. The `embedding` config block. The model registry. The index fingerprint. When to use `ollama` and when to use `onnx`.            |
| Security and operating limits | Nothing.                                                                                                           | Which processes hold a secret and where it lives. What an agent tool can do to the host. When to say yes to a tool call. The boundary of the swarm: what one host can reach.                 |

## Candidate items

Each item is a proposal. The operator picks which ones to build.

### Reference items

1. **`skills-and-personas.md`** — what a skill and a persona are, the project and user scopes, the beacon and coordinator scopes, precedence, the duplicate-id rule, and how an agent receives them. Cross-links to the two agent-owned concepts in `AGENTS.md`: the skills broker and provider pattern.

2. **`networking.md`** — one table of ports and schemes for the four processes. Which link is mTLS and which link is plain. The certificate chain for each link. The pre-approval token flow. The agent-to-beacon pin (`swarm.beaconCertPath`). What happens on each host when one certificate is renewed.

3. **`security-boundaries.md`** — the secret inventory: which process reads which secret, and where the secret is stored. The agent tool surface: what `exec`, `file` and `terminal` can do. The `enabledPlugins` decision as a security decision. The swarm trust boundary. A short list of "ask before you approve this" cases.

### Playbook items

4. **`embeddings.md`** — "Set up semantic search on the beacon". Choose `onnx` or `ollama`, set the `embedding` block, restart the beacon, prove it with a search call, and read the fingerprint warning when the model changes.

5. **`shared-skills.md`** — "Share a skill or a persona across the swarm". Put it at the right scope, prove that each agent sees it, and understand the mirror interval.

## Decisions needed before hand-off

1. Which items go in the first batch? My recommendation: items 1 and 4. They unblock a new user. Items 2, 3 and 5 follow.
2. Should `networking.md` replace the trust section of `knowledge/swarm.md`, or link to it from there? My recommendation: keep one page, move the trust section out of `swarm.md` and into `networking.md`, and leave a two-line pointer. Two pages that both explain trust is how the current drift started.
3. Reference item or playbook, for each subject? The current split is: a reference explains, a playbook does. Item 4 is clearly a playbook. Items 1, 2 and 3 are clearly reference. Item 5 is a playbook.
4. What happens to the item count? Each new item changes `content/manifest.json`, the `toHaveLength` assertion in `content-manifest.test.ts`, and the count in `docs/agents/bootstrap-plugin.md`. Decide whether to state the count in prose at all. My recommendation: state the split by kind, never the total, in prose. A count in prose is a claim that drifts.

## Gates to add

The `plan-bootstrap-content-truth-fixes` plan adds two gates: a retired-flag gate and a playbook availability gate. This seed should add one more:

- **A cross-link gate.** Every item id that a content body names must exist in the manifest. Every reference item must be named by at least one other item. This stops an item from becoming an orphan, and it stops a rename from leaving dead pointers.

## Constraints

- Content must stay in ASD-STE100 Simplified Technical English. It is operator-facing instruction text.
- Content must not point at a repository path. `docs/agents/*.md` is not in the published package (ADR 294 D7).
- An item must not duplicate another item. If two items would state the same fact, one must own it and the other must point to it.
- Every command in an item must name a flag that the target program parses. The retired-flag gate covers the known cases only. Check each new command against the parser.

## Related

- `plan-bootstrap-content-truth-fixes` — the prerequisite. It corrects the existing content.
- `plan-seed-plugin-enable-tool` — the other follow-up.
- ADR 294 — the bootstrap plugin as a knowledge base and playbooks.
- `docs/agents/embedding-providers.md` — the source for the embeddings playbook (ADR 259).
- `docs/agents/config-system.md` — the source for scopes and precedence.
