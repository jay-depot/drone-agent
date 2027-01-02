import type { FastifyInstance } from 'fastify';
import {
  checkDistributableMcpEntry,
  extractSecretRefs,
  isUnderlayAllowed,
  UNDERLAY_ALLOWLIST,
} from 'drone-core';
import * as db from '../db/index.js';
import { maskMcpServerEntry, maskSecretValue } from '../mask.js';
import { buildDistributionEntries } from '../config-resolve.js';
import { notifyConfigChanged } from '../beacon-ws.js';
import { logger } from '../logger.js';

/**
 * Mask a config value for a read endpoint. MCP server entries need a deeper
 * walk than the top-level `maskSecretValue` (their credentials live inside
 * `headers`, `env`, and `auth`).
 */
function maskForRead(key: string, value: string, secret: boolean): string {
  if (key.startsWith('mcp.servers.')) {
    return maskMcpServerEntry(value, secret);
  }
  return secret ? maskSecretValue(value) : value;
}

export default function configRoutes(app: FastifyInstance) {
  // List all config entries. Secret values are masked on read.
  app.get('/config', async () => {
    const entries = db.listCoordinatorConfig();
    return entries.map(entry => ({
      key: entry.key,
      value: maskForRead(entry.key, entry.value, entry.secret),
      secret: entry.secret,
      description: entry.description ?? null,
      updatedAt: entry.updatedAt,
    }));
  });

  // Get a single config entry (masked if secret).
  app.get<{ Params: { key: string } }>(
    '/config/:key',
    async (request, reply) => {
      const entry = db.getCoordinatorConfig(request.params.key);
      if (!entry) {
        return reply.code(404).send({ error: 'Config key not found' });
      }
      return {
        key: entry.key,
        value: maskForRead(entry.key, entry.value, entry.secret),
        secret: entry.secret,
        description: entry.description ?? null,
        updatedAt: entry.updatedAt,
      };
    }
  );

  /**
   * Beacon-facing distribution payload: every `${secret:NAME}` reference has
   * been substituted with the real stored value, and each entry carries a
   * `containsSecrets` flag. RESOLVED SECRET VALUES MUST NEVER BE SURFACED via
   * the UI-facing `/config` GETs above — resolve only here, on the payload
   * the beacon consumes. Dangling references drop the row (per design): a
   * row stays out of distribution until its references resolve or it is
   * removed.
   */
  app.get('/config/distribution', async () => {
    const { entries, dropped } = buildDistributionEntries(
      db.listCoordinatorConfig(),
      db.getSecretValue
    );
    for (const drop of dropped) {
      logger.warn(
        `Dropping config entry "${drop.key}" from distribution: unknown secret reference(s) ${drop.missing.join(', ')}`
      );
    }
    return { entries };
  });

  // Create or update a config entry. The key must match the underlay allowlist.
  app.put<{
    Params: { key: string };
    Body: { value?: string; secret?: boolean; description?: string | null };
  }>('/config/:key', async (request, reply) => {
    const key = request.params.key;
    if (!isUnderlayAllowed(key)) {
      return reply.code(400).send({
        error: `Config key "${key}" is not distributable. Valid patterns: ${UNDERLAY_ALLOWLIST.join(', ')}`,
      });
    }
    const { value, secret, description } = request.body ?? {};

    // providers.* entries are whole-entry units the agent parses as JSON —
    // reject unparseable or non-object values at save time so an authoring
    // mistake (e.g. a trailing comma) cannot ship a silently-dropped row to
    // every agent. Other allowlisted keys carry scalars and are untouched.
    if (
      typeof value === 'string' &&
      value.trim() !== '' &&
      key.startsWith('providers.')
    ) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch (err) {
        parsed = err;
      }
      if (
        parsed instanceof Error ||
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return reply.code(400).send({
          error: `Config key "${key}" must be a JSON object: ${
            parsed instanceof Error
              ? parsed.message
              : 'value is not a JSON object'
          }`,
        });
      }
    }

    // mcp.servers.* entries are whole-entry units too, and only a
    // streamable_http entry is distributable. Validate with the same shared
    // rule the agent applies at underlay-ingest time, so a bad entry is
    // refused here instead of being silently dropped by every agent.
    if (
      typeof value === 'string' &&
      value.trim() !== '' &&
      key.startsWith('mcp.servers.')
    ) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch (err) {
        parsed = err;
      }
      if (parsed instanceof Error) {
        return reply.code(400).send({
          error: `Config key "${key}" must be a JSON object: ${parsed.message}`,
        });
      }
      const check = checkDistributableMcpEntry(key, parsed);
      if (!check.ok) {
        return reply.code(400).send({
          error: `Config key "${key}" is not distributable: ${check.reason}`,
        });
      }
    }

    const existing = db.getCoordinatorConfig(key);

    // Reject references to stored secrets that do not (yet) exist.
    if (typeof value === 'string' && value !== '') {
      const unknown = extractSecretRefs(value).filter(
        name => !db.getSecretValue(name)
      );
      if (unknown.length > 0) {
        return reply.code(400).send({
          error: `Unknown stored secret reference(s): ${unknown.join(', ')}. Create the secret in the Stored Secrets manager first.`,
        });
      }
    }

    // Secrets are write-only: an omitted or empty value on an existing
    // secret entry means "keep the current stored value".
    let effectiveValue = value;
    if (typeof effectiveValue !== 'string' || effectiveValue.trim() === '') {
      if (existing?.secret === true) {
        effectiveValue = existing.value;
      } else {
        return reply.code(400).send({ error: 'value must be a JSON string' });
      }
    }

    const entry = db.upsertCoordinatorConfig({
      key,
      value: effectiveValue,
      secret: secret ?? existing?.secret ?? false,
      description: description ?? existing?.description ?? null,
    });
    notifyConfigChanged();
    return {
      key: entry.key,
      value: maskForRead(entry.key, entry.value, entry.secret),
      secret: entry.secret,
      description: entry.description ?? null,
      updatedAt: entry.updatedAt,
    };
  });

  // Delete a config entry.
  app.delete<{ Params: { key: string } }>(
    '/config/:key',
    async (request, reply) => {
      const deleted = db.deleteCoordinatorConfig(request.params.key);
      if (!deleted) {
        return reply.code(404).send({ error: 'Config key not found' });
      }
      notifyConfigChanged();
      return { success: true };
    }
  );
}
