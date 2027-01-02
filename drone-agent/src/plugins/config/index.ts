import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { mergeConfig, validateConfigFile } from 'drone-swarm-common';
import { ConfigGetBlock } from '../../tui/components/ConfigGetBlock.js';
import { ConfigSetBlock } from '../../tui/components/ConfigSetBlock.js';
import {
  applyAgentConfigLayer,
  createDefaultAgentConfig,
  KNOWN_CONFIG_KEYS,
  type DroneAgentConfig,
  type DroneConfigInjector,
  type DroneConfigLayer,
  type DronePlugin,
  type DroneToolJsonSchema,
  type PartialDroneAgentConfig,
} from 'drone-core';
import {
  CONFIG_DIRECTORY_NAME,
  CONFIG_FILE_NAME,
  loadConfigLayer,
  resolveProjectConfig,
} from '../../runtime/config.js';
import { deepSet } from './helpers.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DroneConfigCapability = {
  /** Returns the resolved DroneAgentConfig (merged across all layers). */
  getConfig: () => DroneAgentConfig;
  /** Returns the config layers (default, user, project) with their file paths. */
  getLayers: () => Promise<DroneConfigLayer[]>;
  /**
   * Write a config value to a specific scope.
   * @param scope 'project' or 'user' (defaults to 'project')
   * @param key Dot-notation key path (e.g. 'ollama.model')
   * @param value The JSON value to set
   */
  setValue: (
    scope: 'project' | 'user',
    key: string,
    value: unknown
  ) => Promise<void>;
  /** Register a config injector for injecting config as underlay. */
  registerInjector: (injector: DroneConfigInjector) => void;
  /** Unregister a config injector by id. */
  unregisterInjector: (injectorId: string) => void;
  /** Get all registered injectors sorted by precedence. */
  getInjectors: () => DroneConfigInjector[];
  /**
   * Rebuild the engine's resolved config by running all registered
   * injectors in precedence order (lowest first = underlay), then applying
   * the on-disk user/project layers on top, so the most-local config wins
   * conflicts (default → injectors → user → project). The allowlisted
   * sections (providers, llm, compaction, session) are applied in place
   * onto the engine's shared config object so already-constructed
   * consumers (llm broker, budget service) observe the underlay. Returns
   * the fully merged config.
   */
  rebuild: () => Promise<DroneAgentConfig>;
  /**
   * Apply a partial config to the LIVE shared config object in place (the
   * allowlisted sections providers/llm/compaction/session), then fire
   * onLayersChanged subscribers. Reads and writes no disk.
   */
  applyLive: (partial: PartialDroneAgentConfig) => void;
  onLayersChanged: (cb: () => void) => () => void;
};

// ---------------------------------------------------------------------------
// Config Injector Registry
// ---------------------------------------------------------------------------

const configInjectors: import('drone-core').DroneConfigInjector[] = [];

function registerInjector(
  injector: import('drone-core').DroneConfigInjector
): void {
  // Remove existing injector with same id
  const existingIdx = configInjectors.findIndex(i => i.id === injector.id);
  if (existingIdx !== -1) {
    configInjectors.splice(existingIdx, 1);
  }
  // Insert in precedence order (lower first)
  const idx = configInjectors.findIndex(
    i => i.precedence > injector.precedence
  );
  if (idx === -1) {
    configInjectors.push(injector);
  } else {
    configInjectors.splice(idx, 0, injector);
  }
}

function unregisterInjector(injectorId: string): void {
  const idx = configInjectors.findIndex(i => i.id === injectorId);
  if (idx !== -1) {
    configInjectors.splice(idx, 1);
  }
}

function getInjectors(): import('drone-core').DroneConfigInjector[] {
  return [...configInjectors];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Get a value at a dot-notation path in a nested object.
 * Returns `undefined` if the path doesn't exist.
 */
function getByPath(obj: Record<string, unknown>, keyPath: string): unknown {
  const parts = keyPath.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * Validate that a dot-notation key path is a known config key.
 * Throws if unknown.
 */
const ENABLED_PLUGINS_PREFIX = 'enabledPlugins.';

function validateConfigKey(key: string): void {
  if (KNOWN_CONFIG_KEYS.includes(key)) return;
  if (
    key.startsWith(ENABLED_PLUGINS_PREFIX) &&
    key.length > ENABLED_PLUGINS_PREFIX.length
  ) {
    return;
  }
  throw new Error(
    `Unknown config key "${key}". Valid keys: ${KNOWN_CONFIG_KEYS.join(', ')}`
  );
}

/**
 * Resolve the user-level config file path.
 */
function resolveUserConfigPath(userConfigPath?: string): string {
  return (
    userConfigPath ??
    path.join(os.homedir(), CONFIG_DIRECTORY_NAME, CONFIG_FILE_NAME)
  );
}

/**
 * Determine which layer a key's value came from by walking layers
 * in reverse (project → user → default) and checking if the layer
 * defines the key.
 */
function resolveLayerProvenance(
  key: string,
  layers: DroneConfigLayer[]
): string {
  // Walk layers in reverse (highest priority first)
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    const value = getByPath(layer.config as Record<string, unknown>, key);
    if (value !== undefined) {
      return layer.scope;
    }
  }
  return 'default';
}

/**
 * Collect all leaf keys with their provenance from the layers.
 */
function collectProvenance(layers: DroneConfigLayer[]): Record<string, string> {
  const provenance: Record<string, string> = {};
  for (const key of KNOWN_CONFIG_KEYS) {
    // Skip top-level container keys — only track leaf keys
    if (key.includes('.')) {
      provenance[key] = resolveLayerProvenance(key, layers);
    }
  }
  return provenance;
}

/**
 * Read an existing config file, deep-set the value, and write it back.
 * Creates the file (and its parent directory) when missing or unparseable.
 */
async function upsertConfigFile(
  filePath: string,
  key: string,
  value: unknown
): Promise<string> {
  let config: Record<string, unknown>;
  try {
    const raw = await readFile(filePath, 'utf-8');
    config = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // File doesn't exist or is corrupt — start fresh
    config = {};
  }

  deepSet(config, key, value);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  return filePath;
}

async function writeConfigValue(
  scope: 'project' | 'user',
  key: string,
  value: unknown,
  userConfigPath?: string
): Promise<string> {
  if (scope === 'user') {
    return upsertConfigFile(resolveUserConfigPath(userConfigPath), key, value);
  }

  const resolution = await resolveProjectConfig(process.cwd());
  if (resolution.skippedDuplicatePath !== undefined) {
    throw new Error(
      `Cannot write project-scope config: the discovered project config (${resolution.skippedDuplicatePath}) is the same file as the user config — the session has no distinct project. Use 'user' scope instead.`
    );
  }

  const filePath =
    resolution.path ??
    path.join(process.cwd(), CONFIG_DIRECTORY_NAME, CONFIG_FILE_NAME);
  return upsertConfigFile(filePath, key, value);
}

/**
 * Re-discover config layers (default, user, project) for provenance
 * and listing purposes.
 */
async function discoverLayers(
  userConfigPath?: string
): Promise<DroneConfigLayer[]> {
  const layers: DroneConfigLayer[] = [
    {
      scope: 'default',
      config: createDefaultAgentConfig(),
    },
  ];

  const userLayer = await loadConfigLayer(
    'user',
    resolveUserConfigPath(userConfigPath)
  );
  if (userLayer) {
    layers.push(userLayer);
  }

  // Duplicates of the user config are silently skipped here; the redundant
  // project-scope load warning is already surfaced once at startup.
  const projectConfigResolution = await resolveProjectConfig(process.cwd());
  if (projectConfigResolution.path) {
    const projectLayer = await loadConfigLayer(
      'project',
      projectConfigResolution.path
    );
    if (projectLayer) {
      layers.push(projectLayer);
    }
  }

  return layers;
}

/**
 * Merge discovered layers into a single DroneAgentConfig.
 */
function mergeLayers(layers: DroneConfigLayer[]): DroneAgentConfig {
  let merged = createDefaultAgentConfig();
  for (const layer of layers) {
    merged = applyAgentConfigLayer(merged, layer.config);
  }
  return merged;
}

/**
 * Apply the allowlisted sections onto the shared config object in place.
 * The engine's getConfig(), the conversation service, and the budget
 * service all share the SAME config object, so consumers that read it at
 * call time observe the refreshed values without an engine refresh path.
 * Used by both rebuild() (disk + injectors) and applyLive() (in-memory).
 */
function applyLiveSectionsInto(
  shared: DroneAgentConfig,
  merged: DroneAgentConfig
): void {
  shared.providers = merged.providers;
  shared.llm = merged.llm;
  shared.compaction = merged.compaction;
  shared.session = merged.session;
  shared.mcp = merged.mcp;
}

// ---------------------------------------------------------------------------
// Tool input schemas
// ---------------------------------------------------------------------------

const configGetSchema: DroneToolJsonSchema = {
  type: 'object',
  properties: {
    showLayers: {
      type: 'boolean',
      description:
        'If true, include layer info (scope, path, keys) in the response.',
    },
    key: {
      type: 'string',
      description:
        'Optional dot-notation key path (e.g. "ollama.model"). When omitted, returns the full resolved config with provenance info.',
    },
  },
  additionalProperties: false,
};

const configSetSchema: DroneToolJsonSchema = {
  type: 'object',
  properties: {
    scope: {
      type: 'string',
      description:
        'Config scope to write to: "project" or "user". Defaults to "project".',
      enum: ['project', 'user'],
    },
    key: {
      type: 'string',
      description:
        'Dot-notation key path (e.g. "ollama.model", "compaction.enabled", "enabledPlugins.<id>").',
    },
    value: {
      description:
        'The value to set. Can be a primitive, boolean, object, or array depending on the key.',
    },
  },
  required: ['key', 'value'],
  additionalProperties: false,
};

const configMergeSchema: DroneToolJsonSchema = {
  type: 'object',
  properties: {
    path: {
      type: 'string',
      description:
        'Path to the JSON file to merge into. A leading "~" expands to the home directory.',
    },
    patch: {
      type: 'object',
      description:
        'The object to merge into the file. Later keys win over the file.',
    },
    validate: {
      type: 'string',
      description:
        'When set to "server-config", the merged object is checked against the server config schema before the write.',
      enum: ['server-config'],
    },
  },
  required: ['path', 'patch'],
  additionalProperties: false,
};

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export type ConfigPluginOptions = {
  /**
   * Explicit user-level config file path. Honours `--config-dir`; falls back
   * to `~/.drone-agent/config.json` when omitted.
   */
  userConfigPath?: string;
};

export function createConfigPlugin(
  options: ConfigPluginOptions = {}
): DronePlugin {
  return {
    metadata: {
      id: 'config',
      name: 'Config',
      version: '0.1.0',
      description:
        'Read and update drone-agent configuration. Exposes tools for viewing config with layer provenance and writing config values.',
      defaultEnabled: true,
    },
    register: async registration => {
      // ── State ──────────────────────────────────────────────────────
      // Cache the layers so we don't re-discover on every tool call.
      // Re-discovered lazily on first use.
      let cachedLayers: DroneConfigLayer[] | null = null;

      // Layer-change subscribers, fired at the end of every rebuild().
      // Per-registration closure state (never module scope): each engine
      // instance gets its own registry, and a registry at module scope
      // would leak subscribers across engines in tests and multi-instance
      // hosts.
      const layerChangeCallbacks: Array<() => void> = [];

      function fireLayerChangeCallbacks(): void {
        for (const callback of layerChangeCallbacks) {
          try {
            callback();
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            registration.logger.warn(
              `onLayersChanged callback failed (non-fatal): ${message}`
            );
          }
        }
      }

      async function getLayers(): Promise<DroneConfigLayer[]> {
        if (!cachedLayers) {
          cachedLayers = await discoverLayers(options.userConfigPath);
        }
        return cachedLayers;
      }

      // ── config.get ──────────────────────────────────────────────────
      registration.registerTool({
        name: 'get',
        description:
          'Returns the current resolved drone-agent configuration. ' +
          'When called without a key, returns the full config with a _provenance map ' +
          'showing which layer (default/user/project) each setting came from. ' +
          'When called with a dot-notation key (e.g. "ollama.model"), returns just that value with its source layer. ' +
          'Pass showLayers=true to include layer info (scope, path, keys) in the response.',
        inputSchema: configGetSchema,
        execute: async input => {
          const layers = await getLayers();
          // Merge the discovered layers ourselves so values and provenance
          // are consistent (the engine's config may differ from disk).
          const mergedConfig = mergeLayers(layers);
          const key = input.key as string | undefined;
          const showLayers = input.showLayers === true;

          if (key) {
            validateConfigKey(key);
            const value = getByPath(
              mergedConfig as unknown as Record<string, unknown>,
              key
            );
            const source = resolveLayerProvenance(key, layers);
            if (showLayers) {
              const layerInfo = layers.map(layer => ({
                scope: layer.scope,
                path: layer.path ?? null,
                keys: Object.keys(layer.config),
              }));
              return JSON.stringify(
                { key, value, source, layers: layerInfo },
                null,
                2
              );
            }
            return JSON.stringify(
              {
                key,
                value,
                source,
              },
              null,
              2
            );
          }

          // Full config with provenance
          const provenance = collectProvenance(layers);
          if (showLayers) {
            const layerInfo = layers.map(layer => ({
              scope: layer.scope,
              path: layer.path ?? null,
              keys: Object.keys(layer.config),
            }));
            return JSON.stringify(
              { ...mergedConfig, _provenance: provenance, layers: layerInfo },
              null,
              2
            );
          }
          return JSON.stringify(
            {
              ...mergedConfig,
              _provenance: provenance,
            },
            null,
            2
          );
        },
        renderComponent: state => ConfigGetBlock({ state }),
      });

      // ── config.set ──────────────────────────────────────────────────
      registration.registerTool({
        name: 'set',
        description:
          'Write a config value to a .drone-agent/config.json file. ' +
          'Defaults to the project scope (writes to <project>/.drone-agent/config.json). ' +
          'Pass scope="user" to write to ~/.drone-agent/config.json instead. ' +
          'The change takes effect on the next session restart. ' +
          'Supports dot-notation key paths (e.g. "ollama.model", "compaction.enabled") ' +
          'and nested object values.',
        inputSchema: configSetSchema,
        execute: async input => {
          const scope = (input.scope as string) || 'project';
          if (scope !== 'project' && scope !== 'user') {
            throw new Error(
              'config.set scope must be "project" or "user". Got: "' +
                scope +
                '".'
            );
          }

          const key = input.key as string;
          if (typeof key !== 'string' || key.trim().length === 0) {
            throw new Error('config.set requires a non-empty key.');
          }

          validateConfigKey(key);

          const value = input.value;
          const filePath = await writeConfigValue(
            scope,
            key,
            value,
            options.userConfigPath
          );

          // Invalidate the layer cache so subsequent reads pick up the change
          cachedLayers = null;

          return JSON.stringify(
            {
              ok: true,
              scope,
              key,
              filePath,
              message: `Config value "${key}" written to ${scope} scope (${filePath}). The change will take effect on the next session restart.`,
            },
            null,
            2
          );
        },
        renderComponent: state => ConfigSetBlock({ state }),
      });

      // ── config.merge ────────────────────────────────────────────────
      registration.registerTool({
        name: 'merge',
        description:
          'Merge an object into a JSON file. Creates the file when absent. ' +
          'With validate="server-config", the merged object is checked against the ' +
          'server config schema, and a failed check refuses the write.',
        inputSchema: configMergeSchema,
        execute: async input => {
          const rawPath =
            typeof input.path === 'string' ? input.path.trim() : '';
          if (rawPath.length === 0) {
            throw new Error('config.merge requires a path.');
          }
          const filePath = rawPath.startsWith('~')
            ? path.join(os.homedir(), rawPath.slice(1))
            : path.resolve(rawPath);

          let existing: Record<string, unknown> = {};
          try {
            const raw = await readFile(filePath, 'utf-8');
            const parsed = JSON.parse(raw) as unknown;
            if (
              parsed &&
              typeof parsed === 'object' &&
              !Array.isArray(parsed)
            ) {
              existing = parsed as Record<string, unknown>;
            }
          } catch {
            existing = {};
          }

          const patch =
            input.patch &&
            typeof input.patch === 'object' &&
            !Array.isArray(input.patch)
              ? (input.patch as Record<string, unknown>)
              : {};
          const merged = mergeConfig(existing, patch);

          if (input.validate === 'server-config') {
            const problems = validateConfigFile(merged);
            if (problems.length > 0) {
              throw new Error(
                `config.merge refused the write: ${problems.join('; ')}`
              );
            }
          }

          await mkdir(path.dirname(filePath), { recursive: true });
          const tmpPath = `${filePath}.tmp-${process.pid}`;
          await writeFile(
            tmpPath,
            JSON.stringify(merged, null, 2) + '\n',
            'utf-8'
          );
          await rename(tmpPath, filePath);

          return JSON.stringify({ ok: true, path: filePath, merged }, null, 2);
        },
      });

      // ── Capability ──────────────────────────────────────────────────
      const capability: DroneConfigCapability = {
        getConfig: () => registration.getConfig(),
        getLayers: async () => {
          const layers = await getLayers();
          return layers;
        },
        setValue: async (scope, key, value) => {
          validateConfigKey(key);
          await writeConfigValue(scope, key, value, options.userConfigPath);
          cachedLayers = null;
        },
        registerInjector: injector => {
          registerInjector(injector);
        },
        unregisterInjector: injectorId => {
          unregisterInjector(injectorId);
        },
        onLayersChanged: cb => {
          layerChangeCallbacks.push(cb);
          return () => {
            const idx = layerChangeCallbacks.indexOf(cb);
            if (idx !== -1) {
              layerChangeCallbacks.splice(idx, 1);
            }
          };
        },
        getInjectors: () => getInjectors(),
        rebuild: async () => {
          // Precedence order, lowest first: injectors run as the underlay
          // (the beacon rides scope 75), then the on-disk user and project
          // layers apply on top so the most-local config wins conflicts —
          // the same default → user → project cascade the startup loader
          // uses. The default layer is skipped: it is already the seed, and
          // re-applying it would clobber underlay values back to defaults.
          let rebuilt = createDefaultAgentConfig();
          for (const injector of getInjectors()) {
            rebuilt = applyAgentConfigLayer(rebuilt, await injector.inject());
          }
          for (const layer of await discoverLayers(options.userConfigPath)) {
            if (layer.scope === 'default') {
              continue;
            }
            rebuilt = applyAgentConfigLayer(rebuilt, layer.config);
          }
          // The engine's getConfig()/registration.getConfig() and the
          // conversation service all share the SAME config object (index.tsx
          // passes resolvedConfig.config to all of them). Consumers read it at
          // call time, so apply the allowlisted underlay sections in place and
          // every consumer observes the refreshed values without an engine
          // refresh path.
          applyLiveSectionsInto(registration.getConfig(), rebuilt);
          // Layers just changed — wake subscribers (llm broker, budget
          // service, …) AFTER the shared mutation so they observe the new
          // values the moment they run. Subscriber errors are non-fatal.
          fireLayerChangeCallbacks();
          return rebuilt;
        },
        applyLive: partial => {
          const shared = registration.getConfig();
          applyLiveSectionsInto(shared, applyAgentConfigLayer(shared, partial));
          fireLayerChangeCallbacks();
        },
      };
      registration.offer(capability);

      // ── Lifecycle ───────────────────────────────────────────────────
      registration.hooks.onPluginsLoaded(async () => {
        registration.logger.info(
          'config plugin ready (use config.get, config.set tools)'
        );
      });
    },
  };
}
