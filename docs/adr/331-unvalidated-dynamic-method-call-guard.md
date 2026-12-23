---
tags:
  [
    decision,
    drone-swarm-common,
    codeql,
    cwe-754,
    security,
    extension-node,
    false-positive,
    beta,
  ]
related:
  [
    325-swarm-tool-injection-ack.md,
    312-codeql-polynomial-regex-frontmatter-parsers.md,
    171-codeql-reenable-in-source-dismissal.md,
  ]
---

# 331 — CodeQL `js/unvalidated-dynamic-method-call` on the extension node's `injectResult` drain

**Summary**

CodeQL reported `Invocation of method with user-controlled name may dispatch to
an unexpected target and cause an exception` (`js/unvalidated-dynamic-method-call`,
CWE-754) at `drone-swarm-common/src/extension-server.ts`, on the `injectResult`
drain. The drain invoked a value looked up by a coordinator-controlled key:
`pendingInjectAcks.get(payload.id)?.(...)`. The fix restructures the call to
hoist the lookup, confirm it produced a function with a `typeof` check, and then
invoke it. Behavior is unchanged.

## Context

`pendingInjectAcks` is a `Map<string, (applied: boolean) => void>`. It is
populated by `injectTools` (key `tools:<timestamp>`) and drained by the
`injectResult` frame the coordinator sends back ([[decisions/325-swarm-tool-injection-ack]]).
`payload.id` comes off the coordinator WebSocket, so it is user-controlled.

CodeQL's `js/unvalidated-dynamic-method-call` query models `Map.get(taintedKey)`
as a value that may be a non-function, and sinks on any **invocation** of that
value whose callee is not a `DotExpr`. The optional call `?.()` counts. The
query's recognized sanitizer is a `typeof x === 'function'` check on the
looked-up value — not `Map.has`, and not an own-property check on the map key.

The alert was a false positive in practice: the map's only producer inserts a
function, so `get` yields the stored function or `undefined`, and `?.()` already
handles `undefined`. But the query cannot prove that, and the project convention
is to remove the flagged shape when a small restructure does it — not to
suppress what it cannot prove.

## Decision

### D1 — Restructure the drain, do not add a suppression comment

The `injectResult` branch hoists the lookup and guards it:

```ts
const settle = payload?.id ? pendingInjectAcks.get(payload.id) : undefined;
if (typeof settle === 'function') {
  settle(payload?.applied === true);
}
```

This is the sanitizer shape the query recognizes (`FunctionCheck` in the query
model). A `// codeql[js/unvalidated-dynamic-method-call]` comment was rejected.
The repo uses in-source suppression for provable false positives that a
restructure cannot express (`js/path-injection` in `wiki-storage.ts`,
`js/reflected-xss` in the Fastify PUT routes). The polynomial-regex precedent
([[decisions/312-codeql-polynomial-regex-frontmatter-parsers]]) is to remove the
redundant shape instead, and this restructure is small.

### D2 — The change is behavior-preserving; the evidence is the scan, not a test

`Map.get` on a `Map<string, Fn>` yields only `Fn | undefined`, so the old `?.()`
and the new `typeof … === 'function'` guard are **runtime-equivalent**. A test
that reverts the change still passes — no unit test can discriminate the two
forms. This was verified by reverting the source and re-running the new tests:
they passed on the vulnerable code too. The discriminating evidence is the next
default-branch CodeQL scan (the workflow's `dismiss-alerts` job and the
`AlertSuppression.ql` pack run on `main` only). Recorded here so a future reader
does not mistake a passing suite for proof the guard "works".

## Consequences

- `extension-server.ts`'s `injectResult` drain now carries a `typeof` guard
  before the call.
- Two tests were added for the previously untested drain path: a registered id
  drains the ack, and a foreign/unknown id is ignored safely. They document
  behavior; they do not discriminate D1.
- The alert clears only after a merge to `main` (the scan scope is the default
  branch).
