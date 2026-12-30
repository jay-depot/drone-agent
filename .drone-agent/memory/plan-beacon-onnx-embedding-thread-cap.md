---
key: plan-beacon-onnx-embedding-thread-cap
tags:
  - plan
  - drone-beacon
  - drone-swarm-common
  - embedding
  - onnx
  - cpu
  - config
created: 2026-12-30T23:09:32.958Z
updated: 2026-12-30T23:09:32.958Z
---

# Plan: Cap ONNX embedding CPU threads (fraction of available cores)

## Status

READY FOR EXECUTION. Assign to the `code` persona. No dependencies on other plans.

## Summary — what and why

The beacon makes all semantic-search vectors in-process. It uses the ONNX
backend through `@huggingface/transformers` (which loads `onnxruntime-node`).

The ONNX runtime uses every CPU core by default. The beacon therefore reaches
100 percent CPU on all cores in bursts. The bursts occur during the periodic
index sweeps and the startup backfills. The sweeps are:

- `SearchIndexer.startPeriodicSweep` — every 5 minutes (hard-coded).
- `WikiIndexer.startPeriodicSweep` — every `wikiIndex.sweepIntervalMs`
  (default 5 minutes).
- `backfillVecChunks` and `backfillBqVecChunks` — at startup.

The embedding loop is serial (one file/page at a time). So the multi-core load
comes only from the ONNX runtime's internal thread pool.

This is not a bug. It is an unintended consequence of the intended design. The
fix is a tuning knob: cap the intra-op thread pool to a fraction of the
available CPUs. The default is 0.5 (half the cores).

The correct knob is `session_options.intraOpNumThreads`. transformers.js
forwards `session_options` to `InferenceSession.create`
(`src/pipelines.js:114,175` -> `src/models/session.js:77` ->
`src/backends/onnx.js:288`). The field `intraOpNumThreads` is the pool that
parallelizes work inside one operator. `interOpNumThreads` does nothing on the
CPU execution provider, so we do not set it.

## Decisions (locked)

| #   | Decision                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Cap = **fraction only**. New key `embedding.onnx.threadFraction`, a number in `(0, 1]`.                                                                     |
| D2  | **Default `0.5`** when the key is absent.                                                                                                                   |
| D3  | Set **`intraOpNumThreads` only**. Do not set `interOpNumThreads`.                                                                                           |
| D4  | **Validate** `threadFraction` in the config loader. Reject a bad value at startup.                                                                          |
| D5  | Ship code + tests + docs + a **changeset** (`patch` for `drone-beacon` and `drone-swarm-common`). No ADR.                                                   |
| D6  | The index fingerprint **must not** change. Thread count changes no vectors. Salting it would force a spurious full reindex.                                 |
| D7  | One shared pure function resolves the count: `resolveThreadCount(fraction, available = os.availableParallelism())` = `max(1, floor(available * fraction))`. |
| D8  | `os.availableParallelism()` is used (cgroup- and affinity-aware), not `os.cpus().length`.                                                                   |

## Out of scope

- The Ollama backend. Its threads are the Ollama daemon's concern.
- Any diagnostic or measurement deliverable. This is a fix only.
- An environment-variable override. Config only.

## Dependencies and order

The steps are in execution order. Steps must run in this order because the
tests and the docs refer to the code the earlier steps add.

| Step | Agent         | Depends on |
| ---- | ------------- | ---------- |
| 1    | code          | —          |
| 2    | code          | 1          |
| 3    | code          | 1          |
| 4    | code          | 1          |
| 5    | code          | 4          |
| 6    | code          | 4          |
| 7    | code          | —          |
| 8    | code          | 2          |
| 9    | code          | 1, 4       |
| 10   | code          | 1, 4       |
| 11   | code + review | all        |

## Step 1 — Add `threadFraction` to `EmbeddingConfig`

File: `drone-swarm-common/src/config-file.ts`

Find the `EmbeddingConfig` interface. Add the new optional field to the `onnx`
sub-block.

```ts
export interface EmbeddingConfig {
  /** Set to false to skip embedding setup. Search is then disabled. */
  enabled?: boolean;
  backend: EmbeddingBackendId;
  model: string;
  ollama?: { host?: string };
  onnx?: {
    dtype?: string;
    device?: string;
    cacheDir?: string;
    /**
     * Fraction of the available CPU cores the ONNX backend may use for
     * intra-op parallelism. A number in (0, 1]. Defaults to 0.5.
     */
    threadFraction?: number;
  };
}
```

## Step 2 — Validate `threadFraction`

File: `drone-swarm-common/src/config-file.ts`

Add one helper function near `validateEmbeddingSubBlock`. Then call it for the
`onnx` sub-block.

```ts
function validateOnnxBlock(value: unknown, errors: string[]): void {
  validateEmbeddingSubBlock(value, 'onnx', errors);
  if (!isPlainObject(value)) {
    return;
  }
  const fraction = value.threadFraction;
  if (fraction === undefined) {
    return;
  }
  if (
    typeof fraction !== 'number' ||
    !Number.isFinite(fraction) ||
    fraction <= 0 ||
    fraction > 1
  ) {
    errors.push('"embedding.onnx.threadFraction" must be a number in (0, 1]');
  }
}
```

In `validateEmbedding`, replace this line:

```ts
validateEmbeddingSubBlock(embedding.onnx, 'onnx', errors);
```

with:

```ts
validateOnnxBlock(embedding.onnx, errors);
```

## Step 3 — Set the default to 0.5

File: `drone-beacon/src/embedding/configure.ts`

Import the default constant from `backend-onnx.js`. Add it to the `defaultEmbeddingConfig()` result.

```ts
import {
  createOnnxBackend,
  DEFAULT_ONNX_THREAD_FRACTION,
} from './backend-onnx.js';
```

```ts
export function defaultEmbeddingConfig(): EmbeddingConfig {
  const config: EmbeddingConfig = {
    backend: 'onnx',
    model: DEFAULT_MODEL_ID,
    onnx: { dtype: 'q8', threadFraction: DEFAULT_ONNX_THREAD_FRACTION },
  };
  const host = process.env.OLLAMA_HOST;
  if (host) {
    config.ollama = { host };
  }
  return config;
}
```

Note: this default applies only when the config file has no `embedding` block.
Step 4 adds a second fallback inside the backend, so a partial `embedding` block
also gets the default.

## Step 4 — Resolve the count and pass `session_options`

File: `drone-beacon/src/embedding/backend-onnx.ts`

Add the `os` import and the constant and the resolver.

```ts
import os from 'node:os';
```

```ts
/** Default CPU-thread fraction for the ONNX backend when config omits it. */
export const DEFAULT_ONNX_THREAD_FRACTION = 0.5;

/**
 * Resolve the ONNX intra-op thread count from a fraction of the available CPUs.
 * The result is never less than one, so the backend always has a worker.
 */
export function resolveThreadCount(
  fraction: number,
  available: number = os.availableParallelism()
): number {
  return Math.max(1, Math.floor(available * fraction));
}
```

Add the new field to `OnnxBackendOptions`.

```ts
export type OnnxBackendOptions = {
  dtype?: string;
  device?: string;
  cacheDir?: string;
  threadFraction?: number;
};
```

In `createOnnxBackend`, compute the count once (outside the returned object).
Rename the local `options` object to `pipelineOptions` to avoid shadowing the
function parameter.

```ts
const dtype = options.dtype ?? 'q8';
const device = options.device ?? 'cpu';
const { cacheDir } = options;
const numThreads = resolveThreadCount(
  options.threadFraction ?? DEFAULT_ONNX_THREAD_FRACTION
);
let extractor: FeatureExtractor | undefined;
```

In `init()`, pass `session_options` to `pipeline`.

```ts
async init(): Promise<void> {
  const { env, pipeline } = await import('@huggingface/transformers');
  if (cacheDir) {
    env.cacheDir = cacheDir;
  }
  const pipelineOptions = {
    dtype: dtype as 'q8',
    device: device as 'cpu',
    session_options: { intraOpNumThreads: numThreads },
  };
  extractor = (await pipeline(
    'feature-extraction',
    modelId,
    pipelineOptions
  )) as unknown as FeatureExtractor;
  capTokenizerToModelWindow(extractor);
},
```

## Step 5 — Test `resolveThreadCount`

File: `drone-beacon/test/embedding/backend-onnx.test.ts` (new file)

```ts
import { describe, expect, it } from 'vitest';

import { resolveThreadCount } from '../../src/embedding/backend-onnx.js';

describe('resolveThreadCount', () => {
  it('takes a fraction of the available CPUs', () => {
    expect(resolveThreadCount(0.5, 8)).toBe(4);
  });

  it('floors a fractional result', () => {
    expect(resolveThreadCount(0.5, 3)).toBe(1);
  });

  it('never returns less than one', () => {
    expect(resolveThreadCount(0.01, 8)).toBe(1);
  });

  it('handles a single CPU', () => {
    expect(resolveThreadCount(1, 1)).toBe(1);
  });
});
```

## Step 6 — Test that `session_options` reaches `pipeline`

File: `drone-beacon/test/embedding/backend-onnx.test.ts` (same file)

Append a second `describe`. Mock the dynamic `@huggingface/transformers` import.
Use `vi.hoisted` so the factory can read the mock.

```ts
import { describe, expect, it, vi } from 'vitest';

import { NOMIC_EMBED_TEXT_V1_5 } from 'drone-core';

import {
  createOnnxBackend,
  resolveThreadCount,
} from '../../src/embedding/backend-onnx.js';

const { pipelineMock } = vi.hoisted(() => ({
  pipelineMock: vi.fn(async () => ({
    tokenizer: { model_max_length: 8192 },
    model: { config: { max_position_embeddings: 2048 } },
  })),
}));

vi.mock('@huggingface/transformers', () => ({
  env: {},
  pipeline: pipelineMock,
}));

describe('createOnnxBackend session options', () => {
  it('passes intraOpNumThreads to the pipeline', async () => {
    const backend = createOnnxBackend(NOMIC_EMBED_TEXT_V1_5, {
      threadFraction: 0.5,
      cacheDir: '/tmp/models',
    });
    await backend.init();

    expect(pipelineMock).toHaveBeenCalledOnce();
    const call = pipelineMock.mock.calls[0];
    const opts = call[2] as {
      session_options?: { intraOpNumThreads?: number };
    };
    expect(opts.session_options?.intraOpNumThreads).toBe(
      resolveThreadCount(0.5)
    );
  });

  it('defaults the fraction when config omits it', async () => {
    pipelineMock.mockClear();
    const backend = createOnnxBackend(NOMIC_EMBED_TEXT_V1_5, {});
    await backend.init();

    const call = pipelineMock.mock.calls[0];
    const opts = call[2] as {
      session_options?: { intraOpNumThreads?: number };
    };
    expect(opts.session_options?.intraOpNumThreads).toBe(
      resolveThreadCount(0.5)
    );
  });
});
```

If vitest cannot resolve `@huggingface/transformers`, add an alias in
`drone-beacon/vitest.config.ts`. The package is installed, so this is not
expected.

## Step 7 — Guard the fingerprint

File: `drone-beacon/test/embedding/fingerprint.test.ts`

Append one test. It proves that a non-vector setting does not change the
fingerprint. It fails if someone adds `threadFraction` to `indexFingerprint`.

```ts
it('ignores non-vector settings such as the thread fraction', () => {
  const base = {
    modelId: 'nomic-embed-text-v1.5',
    dimensions: 768,
    backend: 'onnx',
    dtype: 'q8',
  };
  const tuned = { ...base, threadFraction: 0.25 };
  expect(indexFingerprint(tuned)).toBe(indexFingerprint(base));
});
```

## Step 8 — Test config validation

File: `drone-swarm-common/test/config-file.test.ts`

Append these cases in the embedding `describe` block.

```ts
it('accepts a valid embedding.onnx.threadFraction', () => {
  expect(
    validateConfigFile({
      embedding: { backend: 'onnx', model: 'x', onnx: { threadFraction: 0.5 } },
    })
  ).toEqual([]);
});

it('rejects an out-of-range embedding.onnx.threadFraction', () => {
  expect(
    validateConfigFile({
      embedding: { backend: 'onnx', model: 'x', onnx: { threadFraction: 0 } },
    })
  ).toEqual(['"embedding.onnx.threadFraction" must be a number in (0, 1]']);
  expect(
    validateConfigFile({
      embedding: { backend: 'onnx', model: 'x', onnx: { threadFraction: 1.5 } },
    })
  ).toEqual(['"embedding.onnx.threadFraction" must be a number in (0, 1]']);
});

it('rejects a non-number embedding.onnx.threadFraction', () => {
  expect(
    validateConfigFile({
      embedding: {
        backend: 'onnx',
        model: 'x',
        onnx: { threadFraction: 'half' },
      },
    })
  ).toEqual(['"embedding.onnx.threadFraction" must be a number in (0, 1]']);
});
```

## Step 9 — Update the docs

File: `docs/agents/embedding-providers.md`

Add `threadFraction` to the config example and to the bullet list after it.

```jsonc
{
  "embedding": {
    "backend": "onnx",
    "model": "nomic-embed-text-v1.5",
    "ollama": { "host": "http://127.0.0.1:11434" },
    "onnx": {
      "dtype": "q8",
      "device": "cpu",
      "threadFraction": 0.5,
      "cacheDir": "/var/lib/drone-beacon/embedding-models",
    },
  },
}
```

Add this bullet:

- `onnx.threadFraction` sets the fraction of available CPU cores the ONNX
  backend may use for intra-op parallelism. The default is 0.5. A value must be
  in `(0, 1]`. This value is not part of the index fingerprint, so changing it
  does not force a reindex.

## Step 10 — Add a changeset

File: `.changeset/onnx-embedding-thread-cap.md` (new file)

```md
---
'drone-beacon': patch
'drone-swarm-common': patch
---

Cap the ONNX embedding backend's CPU threads. The new
`embedding.onnx.threadFraction` config key sets the fraction of available CPU
cores the backend may use for intra-op parallelism. The default is 0.5. This
stops periodic embedding sweeps from using every core.
```

## Step 11 — Check the work against the validation criteria

Run the full validation list below. Then dispatch the `review` persona to check
each step's diff against this plan.

1. Search each changed file for the new text. Search for the old text too. A
   reported success with no written change is a failure.
2. Run every command in the Validation Criteria section.
3. Confirm no new LSP errors.

## Validation criteria

All items must pass. No exceptions.

1. **LSP** reports no errors for every changed file.
2. **`pnpm run lint`** passes with zero errors.
3. **`pnpm -r run build`** passes with zero errors.
4. **`pnpm run test`** passes. The new tests in steps 5, 6, 7, and 8 must run
   and pass.
5. **`tsc -p tsconfig.test.json`** passes. A build and a test run do not
   type-check test files.
6. The new tests bite. Revert the `session_options` line in step 4 and confirm
   that the step-6 test fails. Restore the line.
7. The index fingerprint is unchanged. `indexFingerprint` still returns
   `modelId:dimensions:backend:dtype`. The step-7 test passes.

## Notes for the executor

- The beacon package resolves `drone-swarm-common` from its built `dist/`.
  After a change in `drone-swarm-common`, run `pnpm -r run build` before you
  trust LSP or typecheck in `drone-beacon`.
- Use `apply_diff` to change existing files. Use `write` only for the two new
  files.
- Do not commit to `main`. If you are on a feature branch, commit the memory,
  skill, and insight files with the change.

## Execution summary (2026-12-30, agent `code`)

STATUS: COMPLETE. All 11 steps executed. All 7 validation criteria pass.
Executed on branch `rc/beta-1`. No deviations from the plan. No dropped scope.

### What shipped

| File | Change |
| ---- | ------ |
| `drone-swarm-common/src/config-file.ts` | `EmbeddingConfig.onnx.threadFraction?: number`; new `validateOnnxBlock` range-checks `(0, 1]`; `validateEmbedding` calls it. |
| `drone-beacon/src/embedding/backend-onnx.ts` | `DEFAULT_ONNX_THREAD_FRACTION = 0.5`; `resolveThreadCount(fraction, available = os.availableParallelism())`; `OnnxBackendOptions.threadFraction`; `pipeline(...)` now receives `session_options: { intraOpNumThreads }`. |
| `drone-beacon/src/embedding/configure.ts` | `defaultEmbeddingConfig()` sets `onnx.threadFraction = 0.5`. |
| `drone-beacon/test/embedding/backend-onnx.test.ts` | New. 4 `resolveThreadCount` cases + 2 `session_options` cases. |
| `drone-beacon/test/embedding/fingerprint.test.ts` | New guard: a non-vector setting does not change the fingerprint. |
| `drone-swarm-common/test/config-file.test.ts` | 3 new cases: accept valid, reject `0`/`1.5`, reject `'half'`. |
| `docs/agents/embedding-providers.md` | Documents `onnx.threadFraction`. |
| `.changeset/onnx-embedding-thread-cap.md` | Patch for `drone-beacon` + `drone-swarm-common`. |

### Validation results

1. LSP — clean.
2. `pnpm run lint` — pass (prettier reformatted the memory/insight files; benign).
3. `pnpm -r run build` — pass.
4. `pnpm run test` — 5595 passed, 19 skipped, 0 failed.
5. `tsc -p tsconfig.test.json` — pass.
6. Tests bite — reverting the `session_options` line made 2 tests fail
   (`expected undefined to be 7`); line restored, file byte-identical to backup.
7. Fingerprint unchanged — the step-7 guard passes; `indexFingerprint` still
   returns `modelId:dimensions:backend:dtype`.

### Notes and corrections

- The plan's step-6 test snippet typed the `vi.fn` mock with no parameters, so
  `mock.calls[0][2]` was `undefined` under `tsc -p tsconfig.test.json`
  (TS2352/TS2493). Fixed by typing the mock's three pipeline parameters. The
  build and the LSP did NOT catch this — only the test-typecheck gate did. This
  is exactly why criterion 5 is not redundant with criterion 3.
- No code deviations. D1–D8 all honoured as written.
