import os from 'node:os';
import path from 'node:path';
import { render } from 'ink';
import { ModelPicker } from './tui/components/ModelPicker.js';
import type { createConversationService } from './runtime/conversation-service.js';
import type { createDronePluginEngine } from './runtime/plugin-engine.js';
import type {
  createConsoleLogger,
  DiscoveredModel,
  DroneConfigCapability,
  DroneModelEntryConfig,
  DroneProviderConfig,
  LlmProtocolDriver,
} from 'drone-core';
import { createReadlineElicitation } from './elicitation.js';
import { resolveEnvFilePath, upsertEnvVar } from './runtime/env-file.js';
import { writeFileAtomic } from './shared/atomic-write.js';

export type CreateConsoleLogger = ReturnType<typeof createConsoleLogger>;
export type CreateConversationService = ReturnType<
  typeof createConversationService
>;
export type CreateDronePluginEngine = ReturnType<
  typeof createDronePluginEngine
>;

/**
 * Show the Ink-based model picker and resolve with the chosen model id.
 *
 * Used during the first-run flow when no user-level config exists. The
 * picker renders into the normal scrollback (no alt screen) and exits
 * cleanly on Enter or Esc, leaving the terminal in a state where the
 * chat TUI can mount on top without raw-mode collisions.
 */
export function pickModelInteractive(
  models: string[],
  current: string
): Promise<string> {
  return new Promise<string>(resolve => {
    let resolved = false;
    const finish = (model: string): void => {
      if (resolved) return;
      resolved = true;
      instance.unmount();
      resolve(model);
    };
    const instance = render(
      <ModelPicker models={models} current={current} onSelect={finish} />,
      { exitOnCtrlC: true }
    );
  });
}

type CloudProviderId = 'openai' | 'anthropic' | 'openrouter';

type CloudProviderSpec = {
  id: CloudProviderId;
  label: string;
  envVar: string;
  placeholder: string;
  protocol: string;
  baseUrl: string;
  apiVersion?: string;
  /** Fallback list when live discovery fails — never a dead end. */
  seedModels: string[];
};

const CLOUD_PROVIDERS: CloudProviderSpec[] = [
  {
    id: 'openai',
    label: 'OpenAI (cloud)',
    envVar: 'OPENAI_API_KEY',
    placeholder: 'sk-...',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    seedModels: ['gpt-4o', 'gpt-4.1', 'gpt-4.1-mini'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic (cloud)',
    envVar: 'ANTHROPIC_API_KEY',
    placeholder: 'sk-ant-...',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiVersion: '2023-06-01',
    seedModels: ['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (cloud)',
    envVar: 'OPENROUTER_API_KEY',
    placeholder: 'sk-or-v1-...',
    protocol: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    seedModels: [
      'openai/gpt-4o',
      'anthropic/claude-3.5-sonnet',
      'google/gemini-2.0-flash-001',
      'mistralai/mistral-large-2411',
      'meta-llama/llama-3.3-70b-instruct',
    ],
  },
];

type FirstRunPaths = {
  configFile: string;
  envFile: string;
};

/**
 * Choose the highlight index for the discovered catalog: the first model
 * that supports tools, is not an OpenRouter `~`-alias, and carries no
 * `:`-variant suffix. Falls back to the first entry.
 */
export function pickDefaultIndex(models: DiscoveredModel[]): number {
  const index = models.findIndex(
    model =>
      model.supportsTools === true &&
      !model.id.startsWith('~') &&
      !model.id.includes(':')
  );
  return index === -1 ? 0 : index;
}

/**
 * Metadata for one selected model, copied from its discovered entry. An
 * unknown id (the fallback path) yields an empty entry.
 */
function discoveredMeta(
  discovered: DiscoveredModel[],
  id: string
): DroneModelEntryConfig {
  const found = discovered.find(model => model.id === id);
  if (!found) {
    return {};
  }
  const meta: DroneModelEntryConfig = {};
  if (found.contextWindow !== undefined) {
    meta.contextWindow = found.contextWindow;
  }
  if (found.maxOutputTokens !== undefined) {
    meta.maxOutputTokens = found.maxOutputTokens;
  }
  if (found.hasVision !== undefined) {
    meta.hasVision = found.hasVision;
  }
  return meta;
}

/**
 * Build one provider entry from the chosen model. The disk entry carries a
 * `${ENV_VAR}` template; the live entry carries the LITERAL key, because the
 * in-memory config bypasses parse-time template interpolation.
 */
function buildProviderEntry(
  spec: CloudProviderSpec,
  selectedModel: string,
  options: { apiKey: string },
  discovered: DiscoveredModel[]
): DroneProviderConfig {
  const entry: DroneProviderConfig = {
    protocol: spec.protocol,
    apiKey: options.apiKey,
    baseUrl: spec.baseUrl,
    models: { [selectedModel]: discoveredMeta(discovered, selectedModel) },
  };
  if (spec.apiVersion) {
    entry.apiVersion = spec.apiVersion;
  }
  return entry;
}

/**
 * Run the cloud-provider branch: ask for the API key, enable the protocol
 * plugin, discover the catalog, pick a model, then persist and activate it
 * in-process. Returns false when the user supplied no key, so the caller can
 * ask again.
 *
 * The config file carries a `${ENV_VAR}` template and the env file carries the
 * literal key. The live shared config gets the literal key so the running
 * session authenticates without a restart.
 */
async function setupCloudProvider(
  engine: CreateDronePluginEngine,
  spec: CloudProviderSpec,
  elicit: ReturnType<typeof createReadlineElicitation>,
  paths: FirstRunPaths,
  logger: CreateConsoleLogger,
  conversation: CreateConversationService
): Promise<boolean> {
  const keyAnswers = await elicit.ask([
    {
      id: 'apiKey',
      prompt: `Enter your ${spec.label.replace(' (cloud)', '')} API key:`,
      freeform: true,
      placeholder: spec.placeholder,
      inputLabel: 'API key',
    },
  ]);

  const apiKey = keyAnswers.apiKey.trim();
  if (!apiKey) {
    logger.warn(`API key is required for ${spec.id}.`);
    return false;
  }

  await engine.enablePlugin(spec.id);
  const driver = engine.getCapability<{ driver?: LlmProtocolDriver }>(
    spec.id
  )?.driver;

  let discovered: DiscoveredModel[] = [];
  try {
    discovered =
      (await driver?.discoverModels?.({
        protocol: spec.protocol,
        baseUrl: spec.baseUrl,
        apiKey,
      })) ?? [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`Model discovery failed for ${spec.id}: ${msg}`);
  }

  let selectedModel: string;
  if (discovered.length > 0) {
    const ids = discovered.map(model => model.id);
    selectedModel = await pickModelInteractive(
      ids,
      ids[pickDefaultIndex(discovered)]
    );
  } else {
    logger.warn(
      'Model discovery failed; choose from a short list or type an id.'
    );
    const picked = await pickModelInteractive(
      spec.seedModels,
      spec.seedModels[0]
    );
    const modelAnswers = await elicit.ask([
      {
        id: 'model',
        prompt: `Model id (Enter to keep ${picked})`,
        freeform: true,
        defaultValue: picked,
        inputLabel: 'model id',
      },
    ]);
    selectedModel = modelAnswers.model;
  }

  const fullId = `${spec.id}/${selectedModel}`;
  const diskEntry = buildProviderEntry(
    spec,
    selectedModel,
    { apiKey: `\${${spec.envVar}}` },
    discovered
  );
  const liveEntry = buildProviderEntry(
    spec,
    selectedModel,
    { apiKey },
    discovered
  );

  await writeFileAtomic(
    paths.configFile,
    JSON.stringify(
      {
        enabledPlugins: { [spec.id]: true },
        llm: { active: fullId },
        providers: { [spec.id]: diskEntry },
      },
      null,
      2
    ) + '\n'
  );

  const configCap = engine.getCapability<DroneConfigCapability>('config');
  if (configCap?.applyLive) {
    configCap.applyLive({
      providers: { [spec.id]: liveEntry },
      llm: { active: fullId },
    });
  } else {
    logger.warn(
      'Config capability unavailable; restart to use the new provider.'
    );
  }

  try {
    conversation.setModel(fullId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(
      `The new provider is not active in this process. Restart to use it. (${msg})`
    );
  }

  await upsertEnvVar(paths.envFile, spec.envVar, apiKey);
  process.env[spec.envVar] = apiKey;

  logger.info(
    `Wrote ${paths.configFile} with ${spec.id} model "${selectedModel}".`
  );
  logger.info(`Saved the API key to ${paths.envFile}.`);
  return true;
}

/**
 * First-run setup: probe for available providers and ask the user which
 * one to use. Writes the user's choice to the user config file, and writes a
 * cloud API key to the env file so the next launch authenticates.
 */
export async function runFirstRunSetup(
  engine: CreateDronePluginEngine,
  conversation: CreateConversationService,
  logger: CreateConsoleLogger,
  options: { configDir?: string } = {}
): Promise<void> {
  const userConfigDir = path.join(
    options.configDir ?? os.homedir(),
    '.drone-agent'
  );
  const paths: FirstRunPaths = {
    configFile: path.join(userConfigDir, 'config.json'),
    envFile: resolveEnvFilePath(options.configDir),
  };

  // Probe for available providers
  const availableProviders: { id: string; label: string }[] = [];

  // Check if Ollama is reachable via its driver's discovery.
  const ollamaDriver = engine.getCapability<{
    driver: {
      discoverModels?: (config: {
        baseUrl?: string;
      }) => Promise<Array<{ id: string }>>;
    };
  }>('ollama')?.driver;
  if (ollamaDriver?.discoverModels) {
    try {
      const models = (await ollamaDriver.discoverModels({})).map(m => m.id);
      if (models.length > 0) {
        availableProviders.push({ id: 'ollama', label: 'Ollama (local)' });
      }
    } catch {
      // Ollama not reachable — don't add it
    }
  }

  // OpenAI, Anthropic, and OpenRouter are always options (user provides the key)
  for (const spec of CLOUD_PROVIDERS) {
    availableProviders.push({ id: spec.id, label: spec.label });
  }

  if (availableProviders.length === 0) {
    logger.warn(
      'No LLM providers available. Install Ollama (https://ollama.ai) or configure OpenAI/Anthropic/OpenRouter manually.'
    );
    return;
  }

  // Use the readline elicitation to ask the user
  const elicit = createReadlineElicitation();

  while (true) {
    const answers = await elicit.ask([
      {
        id: 'provider',
        prompt: 'Which LLM provider would you like to use?',
        choices: availableProviders.map(p => ({
          value: p.id,
          label: p.label,
        })),
        defaultValue: availableProviders[0].id,
      },
    ]);

    const chosenProvider = answers.provider;

    if (chosenProvider === 'ollama') {
      // Ollama flow: pick a model
      try {
        if (!ollamaDriver?.discoverModels) {
          logger.warn('Ollama capability not available.');
          continue;
        }
        const models = (await ollamaDriver.discoverModels({})).map(m => m.id);
        if (models.length === 0) {
          logger.warn(
            'No Ollama models found. Pull a model first (e.g. "ollama pull llama3.1").'
          );
          continue;
        }

        const selectedModel = await pickModelInteractive(
          models,
          // Current selection for the picker highlight (may be empty on
          // first run — the config has no providers yet).
          ''
        );

        await writeFileAtomic(
          paths.configFile,
          JSON.stringify(
            {
              enabledPlugins: { ollama: true },
              llm: { active: `ollama/${selectedModel}` },
              providers: {
                ollama: {
                  protocol: 'ollama',
                  baseUrl: 'http://127.0.0.1:11434',
                  models: { [selectedModel]: {} },
                },
              },
            },
            null,
            2
          ) + '\n'
        );

        logger.info(
          `Wrote ${paths.configFile} with Ollama model "${selectedModel}".`
        );
        conversation.setModel(`ollama/${selectedModel}`);
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(`Failed to set up Ollama: ${msg}`);
        continue;
      }
    }

    const spec = CLOUD_PROVIDERS.find(p => p.id === chosenProvider);
    if (spec) {
      const done = await setupCloudProvider(
        engine,
        spec,
        elicit,
        paths,
        logger,
        conversation
      );
      if (done) {
        return;
      }
      continue;
    }

    // Unknown choice — loop back
    logger.warn('Unknown provider. Please choose again.');
  }
}
