import { DroneLlmError, toDroneLlmUsage } from 'drone-core';
import type {
  DiscoveredModel,
  DroneChatRequest,
  DroneContextWindowInfo,
  DroneLogger,
  DroneLlmProvider,
  DroneLlmUsage,
  DroneStreamDelta,
} from 'drone-core';
import { Ollama, type ShowResponse } from 'ollama';
import type { ToolCall } from 'ollama';
import { isTransientStatus } from '../../runtime/llm-retry.js';

/** Reasoning level → Ollama `think` parameter (off disables thinking). */
export function mapReasoningLevel(
  level: string | undefined
): boolean | string | undefined {
  if (level === undefined) return undefined;
  if (level === 'off') return false;
  return level;
}

/**
 * camelCase driver parameters → Ollama `options{}` envelope. Known keys are
 * translated to their wire names; unknown keys pass through verbatim
 * (warned by the broker); `extra` merges silently.
 */
export function buildOllamaOptions(input: {
  parameters?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  const wireNames: Record<string, string> = {
    topP: 'top_p',
    topK: 'top_k',
    minP: 'min_p',
    repeatPenalty: 'repeat_penalty',
    numCtx: 'num_ctx',
    numPredict: 'num_predict',
    keepAlive: 'keep_alive',
  };
  for (const [key, value] of Object.entries(input.parameters ?? {})) {
    if (value === undefined || value === null) continue;
    options[wireNames[key] ?? key] = value;
  }
  for (const [key, value] of Object.entries(input.extra ?? {})) {
    options[key] = value;
  }
  return options;
}

/**
 * Window size pinned for LOCAL models when nothing else constrains num_ctx
 * (no resident ps entry, no request parameter, no Modelfile directive).
 * Ollama's own default is VRAM-probed and unpredictable across hosts, and a
 * bare 4096 cannot run a coding agent workload — so we pin our own and make
 * what we send identical to what we report.
 */
export const OLLAMA_LOCAL_NUM_CTX_PIN = 16384;

/** Fallback window when /api/show itself fails (pre-existing behavior). */
const OLLAMA_SHOW_FAILURE_FALLBACK_TOKENS = 32768;

/**
 * Extract `num_ctx <n>` from an ollama Modelfile PARAMETERS blob
 * (`/api/show`.parameters, newline-separated PARAMETER directives).
 */
export function parseModelfileNumCtx(parameters?: string): number | null {
  if (typeof parameters !== 'string') {
    return null;
  }
  for (const line of parameters.split('\n')) {
    const match = /^\s*num_ctx\s+(\d+)\s*$/i.exec(line);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
}

/**
 * Cloud models are hosted by ollama.com: nothing local constrains their
 * context, and the advertised training length IS the enforced window.
 * Signal: name suffix (`:cloud` / `-cloud`) or absence of local artifacts
 * (clouds carry neither a Modelfile nor a parameters blob).
 */
export function isCloudModel(
  show: Pick<ShowResponse, 'modelfile' | 'parameters'>,
  modelName: string
): boolean {
  const name = modelName.toLowerCase();
  if (name.endsWith(':cloud') || name.endsWith('-cloud')) {
    return true;
  }
  const hasModelfile =
    typeof show.modelfile === 'string' && show.modelfile.trim().length > 0;
  const hasParameters =
    typeof show.parameters === 'string' && show.parameters.trim().length > 0;
  return !hasModelfile && !hasParameters;
}

/**
 * Read the runtime-enforced context length for a RESIDENT model from
 * `/api/ps`. Never triggers a load: absent/stale entries yield null.
 * The server reports `context_length` per entry; the installed client's
 * types predate that field, hence the defensive access.
 */
export async function fetchPsContextLength(
  client: Ollama,
  model: string
): Promise<number | null> {
  try {
    const ps = await client.ps();
    const entry = ps.models.find(
      candidate => candidate.name === model || candidate.model === model
    );
    const raw = (entry as { context_length?: unknown } | undefined)?.[
      'context_length'
    ];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

function coercePositiveNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return null;
}

export function extractContextWindowTokens(
  showResponse: ShowResponse
): number | null {
  const modelInfo = showResponse.model_info;
  const readModelInfoValue = (key: string): unknown => {
    if (modelInfo instanceof Map) {
      return modelInfo.get(key);
    }
    if (typeof modelInfo === 'object' && modelInfo !== null) {
      return (modelInfo as Record<string, unknown>)[key];
    }
    return undefined;
  };

  const coerceNumber = (rawValue: unknown): number | null => {
    if (
      typeof rawValue === 'number' &&
      Number.isFinite(rawValue) &&
      rawValue > 0
    ) {
      return rawValue;
    }
    if (typeof rawValue === 'string') {
      const parsed = Number(rawValue);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    return null;
  };

  const generalArchitecture = readModelInfoValue('general.architecture');
  const primaryKeys = [
    'general.context_length',
    'llama.context_length',
    'gemma.context_length',
    'qwen2.context_length',
    'context_length',
  ];
  if (
    typeof generalArchitecture === 'string' &&
    generalArchitecture.trim().length > 0
  ) {
    primaryKeys.unshift(`${generalArchitecture}.context_length`);
  }

  for (const key of primaryKeys) {
    const value = coerceNumber(readModelInfoValue(key));
    if (value !== null) {
      return value;
    }
  }

  // Last resort: scan any "<arch>.context_length" entry — covers new
  // architectures (e.g. deepseek4) that haven't been added to primaryKeys yet.
  if (typeof modelInfo === 'object' && modelInfo !== null) {
    const entries: Iterable<[string, unknown]> =
      modelInfo instanceof Map
        ? modelInfo.entries()
        : Object.entries(modelInfo);
    for (const [key, value] of entries) {
      if (typeof key === 'string' && key.endsWith('.context_length')) {
        const parsed = coerceNumber(value);
        if (parsed !== null) {
          return parsed;
        }
      }
    }
  }

  return null;
}

function readCapabilityFlags(showResponse: ShowResponse): {
  hasVision: boolean;
  supportsTools: boolean;
} {
  const hasCapability = (key: string): boolean => {
    const capabilities: unknown = showResponse.capabilities;
    if (Array.isArray(capabilities)) {
      return capabilities.includes(key);
    }
    if (capabilities instanceof Set) {
      return capabilities.has(key);
    }
    if (capabilities instanceof Map) {
      return Boolean(capabilities.get(key));
    }
    return false;
  };
  return {
    hasVision: hasCapability('vision'),
    supportsTools: hasCapability('tools'),
  };
}

/** Ollama parameter table — validated against by the broker enrichment. */
export const ollamaParameterSchema = {
  parameters: {
    temperature: { type: 'number', description: 'Sampling temperature.' },
    topP: { type: 'number', description: 'Nucleus sampling probability.' },
    topK: { type: 'number', description: 'Top-K sampling size.' },
    minP: { type: 'number', description: 'Minimum probability threshold.' },
    repeatPenalty: { type: 'number' },
    numCtx: {
      type: 'number',
      description: 'Context window size (wire key: num_ctx).',
    },
    numPredict: {
      type: 'number',
      description: 'Max tokens to predict (wire key: num_predict).',
    },
    seed: { type: 'number' },
    stop: { type: 'string[]', description: 'Stop sequences.' },
    keepAlive: {
      type: 'string',
      description: 'Model keep-alive duration (wire key: keep_alive).',
    },
  },
} as const;

/**
 * Drain an ollama chat stream into one response object: concatenate the
 * per-chunk content and thinking deltas, keep the last non-empty tool_calls
 * batch, and take the final prompt/eval token counts. Streaming is what lets
 * the SDK honour an AbortSignal mid-flight.
 */
export async function accumulateOllamaStream(
  stream: AsyncIterable<{
    message?: { content?: string; thinking?: string; tool_calls?: ToolCall[] };
    prompt_eval_count?: number;
    eval_count?: number;
  }>,
  onDelta?: (delta: DroneStreamDelta) => void
): Promise<{
  message: { content: string; thinking: string; tool_calls?: ToolCall[] };
  prompt_eval_count?: number;
  eval_count?: number;
}> {
  let content = '';
  let thinking = '';
  let toolCalls: ToolCall[] | undefined;
  let promptEval: number | undefined;
  let evalCount: number | undefined;
  for await (const chunk of stream) {
    if (chunk.message?.content) {
      content += chunk.message.content;
      onDelta?.({ channel: 'content', text: chunk.message.content });
    }
    if (chunk.message?.thinking) {
      thinking += chunk.message.thinking;
      onDelta?.({ channel: 'reasoning', text: chunk.message.thinking });
    }
    if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
      toolCalls = chunk.message.tool_calls;
    }
    if (typeof chunk.prompt_eval_count === 'number') {
      promptEval = chunk.prompt_eval_count;
    }
    if (typeof chunk.eval_count === 'number') evalCount = chunk.eval_count;
  }
  return {
    message: {
      content,
      thinking,
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    },
    prompt_eval_count: promptEval,
    eval_count: evalCount,
  };
}

/**
 * Build the ollama DroneLlmProvider from a resolved provider entry. The
 * provider reads connection details exclusively from the entry.
 */
export function createOllamaProvider(providerConfig: {
  baseUrl?: string;
  apiKey?: string;
  logger?: DroneLogger;
}): DroneLlmProvider {
  const host = providerConfig.baseUrl ?? 'http://127.0.0.1:11434';
  const logger = providerConfig.logger;
  const client = new Ollama({
    host,
    ...(providerConfig.apiKey
      ? { headers: { Authorization: `Bearer ${providerConfig.apiKey}` } }
      : {}),
  });

  const warnedExceedsAdvertised = new Set<string>();

  return {
    getContextWindowInfo: async ({ model, parameters, extra }) => {
      let result: DroneContextWindowInfo;
      let advertised: number | null = null;
      try {
        const showResponse = await client.show({ model });
        advertised = extractContextWindowTokens(showResponse);

        if (isCloudModel(showResponse, model)) {
          // Cloud models run at their advertised training length: nothing
          // local constrains them, so the catalog number IS enforcement.
          result = advertised
            ? {
                model,
                contextWindowTokens: advertised,
                source: 'provider',
                detail: 'advertised (cloud)',
              }
            : {
                model,
                contextWindowTokens: OLLAMA_SHOW_FAILURE_FALLBACK_TOKENS,
                source: 'default',
                detail: 'show fallback (cloud)',
              };
        } else {
          // Local models: report what will actually be enforced. The
          // resident ps entry wins even over our own request value because
          // ollama may have clamped it (VRAM); over-reporting causes
          // hard request rejections, under-reporting only wastes headroom.
          const psTokens = await fetchPsContextLength(client, model);
          const requestTokens = coercePositiveNumber(
            buildOllamaOptions({ parameters, extra }).num_ctx
          );
          const modelfileTokens = parseModelfileNumCtx(
            typeof showResponse.parameters === 'string'
              ? showResponse.parameters
              : undefined
          );

          if (psTokens !== null) {
            result = {
              model,
              contextWindowTokens: psTokens,
              source: 'provider',
              detail: 'ps-resident',
            };
          } else if (requestTokens !== null) {
            result = {
              model,
              contextWindowTokens: requestTokens,
              source: 'provider',
              detail: 'request num_ctx',
            };
          } else if (modelfileTokens !== null) {
            result = {
              model,
              contextWindowTokens: modelfileTokens,
              source: 'provider',
              detail: 'modelfile num_ctx',
            };
          } else {
            result = {
              model,
              contextWindowTokens: OLLAMA_LOCAL_NUM_CTX_PIN,
              source: 'provider',
              detail: `driver pin ${OLLAMA_LOCAL_NUM_CTX_PIN}`,
            };
          }
        }
      } catch {
        result = {
          model,
          contextWindowTokens: OLLAMA_SHOW_FAILURE_FALLBACK_TOKENS,
          source: 'default',
        };
      }

      if (
        logger &&
        advertised !== null &&
        result.contextWindowTokens > advertised &&
        !warnedExceedsAdvertised.has(model)
      ) {
        warnedExceedsAdvertised.add(model);
        logger.warn(
          `ollama: resolved context window for ${model} (${result.contextWindowTokens}) exceeds the advertised training length (${advertised}); assuming rope scaling. Verify num_ctx if you see truncation.`
        );
      }

      return result;
    },
    chat: async ({
      model,
      messages,
      tools,
      reasoningLevel,
      debug,
      parameters,
      extra,
      signal,
      onDelta,
    }: DroneChatRequest) => {
      let response;
      const options = buildOllamaOptions({ parameters, extra });

      const outboundMessages = messages.map(toOllamaMessage);

      if (debug) {
        console.error(`[llm:request] ollama.chat({ model: ${model}, ... })`);
        console.error(
          `[llm:request] messages: ${JSON.stringify(outboundMessages)}`
        );
      }

      try {
        const stream = await client.chat({
          model,
          messages: outboundMessages,
          tools: tools && tools.length > 0 ? toOllamaTools(tools) : undefined,
          think: mapReasoningLevel(reasoningLevel) as
            boolean | 'low' | 'medium' | 'high' | undefined,
          stream: true,
          ...(Object.keys(options).length > 0 ? { options } : {}),
        });
        const onAbort = () => stream.abort();
        if (signal) {
          if (signal.aborted) stream.abort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
        try {
          response = await accumulateOllamaStream(stream, onDelta);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        if (debug) {
          console.error(
            `[llm:response] error: ${error instanceof Error ? error.message : String(error)}`
          );
        }

        const message = error instanceof Error ? error.message : String(error);
        const statusCode =
          typeof error === 'object' && error !== null && 'status_code' in error
            ? Number((error as { status_code: unknown }).status_code)
            : undefined;
        const statusSuffix = statusCode ? ` (HTTP ${statusCode})` : '';

        if (message.includes('not found')) {
          throw new DroneLlmError(
            `Ollama model ${model} is not available at ${host}. Pull it with "ollama pull ${model}" or update your providers config to use an installed model.`,
            {
              status: statusCode ?? 404,
              retryable: false,
            }
          );
        }

        throw new DroneLlmError(
          `Ollama chat request failed for model ${model} at ${host}: ${message}${statusSuffix}`,
          {
            status: statusCode ?? undefined,
            retryable:
              statusCode !== undefined && isTransientStatus(statusCode),
          }
        );
      }

      if (debug) {
        console.error(`[llm:response] ${JSON.stringify(response)}`);
      }

      const normalized: {
        message: string;
        reasoning?: string;
        usage?: DroneLlmUsage;
        toolCalls?: Array<{
          id?: string;
          name: string;
          arguments: Record<string, unknown>;
        }>;
      } = {
        message: response.message.content || '',
      };

      if (response.message.thinking) {
        normalized.reasoning = response.message.thinking;
      }

      if (
        response.message.tool_calls &&
        response.message.tool_calls.length > 0
      ) {
        normalized.toolCalls =
          response.message.tool_calls.map(normalizeToolCall);
      }

      const usage = toDroneLlmUsage({
        prompt: response.prompt_eval_count,
        completion: response.eval_count,
      });
      if (usage) {
        normalized.usage = usage;
      }

      return normalized;
    },
  };
}

/**
 * Discover models via `/api/tags` enriched with `/api/show` metadata:
 * capability flags → hasVision/supportsTools; model_info → contextWindow.
 * Individual probe failures degrade that model's metadata to id-only rather
 * than failing discovery.
 */
export async function discoverOllamaModels(
  baseUrl?: string
): Promise<DiscoveredModel[]> {
  const host = baseUrl ?? 'http://127.0.0.1:11434';
  const client = new Ollama({ host });
  const listed = await client.list();
  return Promise.all(
    listed.models.map(async entry => {
      const discovered: DiscoveredModel = { id: entry.name };
      try {
        const show = await client.show({ model: entry.name });
        if (isCloudModel(show, entry.name)) {
          // Catalog data outranks the live probe broker-side, so publishing
          // a contextWindow here for LOCAL models would permanently mask
          // the probe's runtime resolution with the training max. Cloud
          // models have no local num_ctx concept — their advertised length
          // IS the enforced window, so it is safe to publish.
          const contextWindow = extractContextWindowTokens(show);
          if (contextWindow) {
            discovered.contextWindow = contextWindow;
          }
        }
        const flags = readCapabilityFlags(show);
        discovered.hasVision = flags.hasVision;
        discovered.supportsTools = flags.supportsTools;
      } catch {
        // Probe failed — keep the bare id.
      }
      return discovered;
    })
  );
}

function normalizeToolCall(toolCall: {
  function: { name: string; arguments: unknown };
}): { id?: string; name: string; arguments: Record<string, unknown> } {
  return {
    id:
      'id' in toolCall && typeof toolCall.id === 'string'
        ? toolCall.id
        : undefined,
    name: toolCall.function.name,
    arguments: toolCall.function.arguments as Record<string, unknown>,
  };
}

function toOllamaMessage(message: {
  role: string;
  content: string;
  images?: Array<{ data: string }>;
  toolName?: string;
  toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>;
}) {
  return {
    role: message.role,
    content: message.content,
    images: message.images?.map(img => img.data),
    tool_name: message.toolName,
    tool_calls: message.toolCalls?.map(toolCall => ({
      function: {
        name: toolCall.name,
        arguments: toolCall.arguments,
      },
    })),
  };
}

function toOllamaTools(
  tools: Array<{
    name: string;
    description: string;
    inputSchema?: object;
  }>
) {
  return tools.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema ?? {
        type: 'object' as const,
        properties: {},
        additionalProperties: true,
      },
    },
  }));
}
