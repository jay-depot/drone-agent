import os from 'node:os';
import path from 'node:path';
import { render } from 'ink';
import { ModelPicker } from './tui/components/ModelPicker.js';
import type { createConversationService } from './runtime/conversation-service.js';
import type { createDronePluginEngine } from './runtime/plugin-engine.js';
import type { createConsoleLogger } from 'drone-core';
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
  models: Array<{ id: string; contextWindow: number }>;
  defaultModelIndex: number;
};

const CLOUD_PROVIDERS: CloudProviderSpec[] = [
  {
    id: 'openai',
    label: 'OpenAI (cloud)',
    envVar: 'OPENAI_API_KEY',
    placeholder: 'sk-...',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: [
      { id: 'gpt-4o', contextWindow: 128000 },
      { id: 'gpt-4.1', contextWindow: 1047576 },
      { id: 'gpt-4.1-mini', contextWindow: 1047576 },
    ],
    defaultModelIndex: 0,
  },
  {
    id: 'anthropic',
    label: 'Anthropic (cloud)',
    envVar: 'ANTHROPIC_API_KEY',
    placeholder: 'sk-ant-...',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiVersion: '2023-06-01',
    models: [
      { id: 'claude-haiku-4-5', contextWindow: 200000 },
      { id: 'claude-sonnet-4-6', contextWindow: 1000000 },
      { id: 'claude-opus-4-8', contextWindow: 1000000 },
    ],
    defaultModelIndex: 1,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (cloud)',
    envVar: 'OPENROUTER_API_KEY',
    placeholder: 'sk-or-v1-...',
    protocol: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [
      { id: 'openai/gpt-4o', contextWindow: 128000 },
      { id: 'anthropic/claude-3.5-sonnet', contextWindow: 200000 },
      { id: 'google/gemini-2.0-flash-001', contextWindow: 1000000 },
      { id: 'mistralai/mistral-large-2411', contextWindow: 128000 },
      { id: 'meta-llama/llama-3.3-70b-instruct', contextWindow: 128000 },
    ],
    defaultModelIndex: 0,
  },
];

type FirstRunPaths = {
  configFile: string;
  envFile: string;
};

/**
 * Build the user config object for a chosen cloud provider. The apiKey is
 * written as a `${ENV_VAR}` template — the literal key lives in the env file,
 * so the config file stays shareable.
 */
function buildProviderConfig(
  spec: CloudProviderSpec,
  selectedModel: string
): Record<string, unknown> {
  const provider: Record<string, unknown> = {
    protocol: spec.protocol,
    apiKey: `\${${spec.envVar}}`,
    baseUrl: spec.baseUrl,
    models: Object.fromEntries(
      spec.models.map(m => [m.id, { contextWindow: m.contextWindow }])
    ),
  };
  if (spec.apiVersion) {
    provider['apiVersion'] = spec.apiVersion;
  }
  return {
    enabledPlugins: { [spec.id]: true },
    llm: { active: `${spec.id}/${selectedModel}` },
    providers: { [spec.id]: provider },
  };
}

/**
 * Run the cloud-provider branch: ask for the API key and model, write the
 * config and the env file, then activate the model. Returns false when the
 * user supplied no key, so the caller can ask again.
 *
 * The config file carries a `${ENV_VAR}` template and the env file carries the
 * literal key. The env file is loaded at the next start, so a later launch
 * authenticates without a manual export.
 */
async function setupCloudProvider(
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

  const modelAnswers = await elicit.ask([
    {
      id: 'model',
      prompt: 'Which model would you like to use as default?',
      choices: spec.models.map(m => ({ value: m.id, label: m.id })),
      defaultValue: spec.models[spec.defaultModelIndex].id,
    },
  ]);

  const selectedModel = modelAnswers.model;

  await writeFileAtomic(
    paths.configFile,
    JSON.stringify(buildProviderConfig(spec, selectedModel), null, 2) + '\n'
  );
  await upsertEnvVar(paths.envFile, spec.envVar, apiKey);
  process.env[spec.envVar] = apiKey;

  logger.info(
    `Wrote ${paths.configFile} with ${spec.id} model "${selectedModel}".`
  );
  logger.info(`Saved the API key to ${paths.envFile}.`);
  try {
    conversation.setModel(selectedModel);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(
      `The new provider is not active in this process. Restart to use it. (${msg})`
    );
  }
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
        conversation.setModel(selectedModel);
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
