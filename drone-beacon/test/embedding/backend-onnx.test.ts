import { describe, expect, it, vi } from 'vitest';

import { NOMIC_EMBED_TEXT_V1_5 } from 'drone-core';

import {
  createOnnxBackend,
  resolveThreadCount,
} from '../../src/embedding/backend-onnx.js';

const { pipelineMock } = vi.hoisted(() => ({
  pipelineMock: vi.fn(
    async (
      _task: string,
      _model: string,
      _options: { session_options?: { intraOpNumThreads?: number } }
    ) => ({
      tokenizer: { model_max_length: 8192 },
      model: { config: { max_position_embeddings: 2048 } },
    })
  ),
}));

vi.mock('@huggingface/transformers', () => ({
  env: {},
  pipeline: pipelineMock,
}));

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

describe('createOnnxBackend session options', () => {
  it('passes intraOpNumThreads to the pipeline', async () => {
    const backend = createOnnxBackend(NOMIC_EMBED_TEXT_V1_5, {
      threadFraction: 0.5,
      cacheDir: '/tmp/models',
    });
    await backend.init();

    expect(pipelineMock).toHaveBeenCalledOnce();
    const opts = pipelineMock.mock.calls[0][2];
    expect(opts.session_options?.intraOpNumThreads).toBe(
      resolveThreadCount(0.5)
    );
  });

  it('defaults the fraction when config omits it', async () => {
    pipelineMock.mockClear();
    const backend = createOnnxBackend(NOMIC_EMBED_TEXT_V1_5, {});
    await backend.init();

    const opts = pipelineMock.mock.calls[0][2];
    expect(opts.session_options?.intraOpNumThreads).toBe(
      resolveThreadCount(0.5)
    );
  });
});
