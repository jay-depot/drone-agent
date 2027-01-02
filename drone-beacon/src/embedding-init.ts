import type { DroneEmbeddingModelSpec } from 'drone-core';
import { getEmbeddingModel } from 'drone-core';
import type { EmbeddingConfig } from 'drone-swarm-common';

import {
  createConfiguredEmbeddingProvider,
  type ConfiguredEmbedding,
} from './embedding/index.js';

import {
  getEmbeddingMeta,
  rebuildVecTables,
  setEmbeddingMeta,
} from './db/index.js';
import { logger } from './logger.js';

/** Builds the configured embedding provider. Injectable for testing. */
export type EmbeddingFactory = (
  config: EmbeddingConfig,
  cacheDir: string
) => Promise<ConfiguredEmbedding>;

/**
 * Resolve a canonical model id to its spec. Throws with the known ids listed
 * when the id is unknown, so the beacon can fail fast with a fixable message.
 */
export function resolveEmbeddingSpec(
  config: EmbeddingConfig
): DroneEmbeddingModelSpec {
  const spec = getEmbeddingModel(config.model);
  if (!spec) {
    throw new Error(
      `Unknown embedding model "${config.model}". Set "embedding.model" to a known id.`
    );
  }
  return spec;
}

/**
 * Build the embedding provider and reconcile the stored embedding identity.
 *
 * Degrades gracefully: when the configured backend cannot start, this logs a
 * warning and returns null so the beacon still boots. Search stays disabled
 * while no provider is available. An unknown model id still throws from
 * resolveEmbeddingSpec — a bad id is a configuration error, not a runtime one.
 *
 * When the stored dimensions differ from the new identity, every vector table
 * is rebuilt at the new width and all indexed content is dropped so the next
 * index pass repopulates it.
 */
export async function initEmbedding(
  config: EmbeddingConfig,
  cacheDir: string,
  createProvider: EmbeddingFactory = createConfiguredEmbeddingProvider
): Promise<ConfiguredEmbedding | null> {
  resolveEmbeddingSpec(config);

  let embedding: ConfiguredEmbedding;
  try {
    embedding = await createProvider(config, cacheDir);
  } catch (err) {
    logger.warn(
      `Embedding provider "${config.backend}" for model "${config.model}" ` +
        `failed to start: ${err instanceof Error ? err.message : String(err)}. ` +
        'Search is disabled. Set "embedding.enabled" to false to hide this warning.'
    );
    return null;
  }

  const storedMeta = getEmbeddingMeta();
  if (storedMeta && storedMeta.dimensions !== embedding.identity.dimensions) {
    logger.info(
      `Embedding dimensions changed (${storedMeta.dimensions} -> ${embedding.identity.dimensions}); rebuilding vector tables`
    );
    rebuildVecTables(embedding.identity.dimensions);
  }
  setEmbeddingMeta(embedding.identity);

  return embedding;
}
