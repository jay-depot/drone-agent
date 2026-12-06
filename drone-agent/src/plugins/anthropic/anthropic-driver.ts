import {
  DroneLlmError,
  type DiscoveredModel,
  type DroneLlmProvider,
} from 'drone-core';
import {
  fromAnthropicResponse,
  toAnthropicRequestParts,
} from './anthropic-adapter.js';
import type { AnthropicChatResponse } from './anthropic-adapter.js';
import { parseSseStream } from '../../shared/sse.js';
import {
  isTransientStatus,
  parseRetryAfterMs,
} from '../../runtime/llm-retry.js';
import type { DroneStreamDelta } from 'drone-core';

/** Driver default when a provider/model declares no maxOutputTokens. */
export const ANTHROPIC_DEFAULT_MAX_OUTPUT_TOKENS = 8192;

/**
 * Reasoning level → thinking budget as a fraction of maxOutputTokens
 * (low≈10%, medium/high/max≈50%, off/undefined → no thinking block).
 */
export function anthropicThinkingBudget(
  level: string | undefined,
  maxOutputTokens: number
): number | undefined {
  if (level === undefined || level === 'off') return undefined;
  if (level === 'low') return Math.floor(maxOutputTokens * 0.1);
  return Math.floor(maxOutputTokens * 0.5);
}

export const anthropicParameterSchema = {
  parameters: {
    temperature: { type: 'number' },
    topP: { type: 'number', description: 'Wire key: top_p.' },
    topK: { type: 'number', description: 'Wire key: top_k.' },
    stopSequences: {
      type: 'string[]',
      description: 'Wire key: stop_sequences.',
    },
  },
} as const;

export type AnthropicDriverConfig = {
  baseUrl?: string;
  apiKey?: string;
  apiVersion?: string;
  headers?: Record<string, string>;
};

/**
 * Build the Anthropic DroneLlmProvider from a resolved provider entry.
 *
 * Wire `max_tokens` comes from resolved `maxOutputTokens` metadata (driver
 * default when absent) instead of borrowing `session.responseReserveTokens`
 * — this is the one intentional behavior change of this refactor.
 */
export function createAnthropicProvider(
  config: AnthropicDriverConfig,
  resolveMaxOutputTokens: () => number
): DroneLlmProvider {
  const baseUrl = config.baseUrl ?? 'https://api.anthropic.com';

  return {
    chat: async ({
      model,
      messages,
      tools,
      reasoningLevel,
      debug,
      parameters,
      extra,
      maxOutputTokens,
      hasVision,
      signal,
      onDelta,
    }) => {
      if (!config.apiKey) {
        throw new DroneLlmError(
          'Anthropic API key is not configured. Set providers.<id>.apiKey in your config or use a ${VAR} environment reference.'
        );
      }

      const effectiveMaxOutputTokens =
        maxOutputTokens ?? resolveMaxOutputTokens();

      const body = toAnthropicRequestParts({
        model,
        messages,
        reasoningLevel,
        tools,
        maxTokens: effectiveMaxOutputTokens,
        parameters,
        extra,
      });
      if (onDelta) {
        (body as { stream?: boolean }).stream = true;
      }

      if (debug) {
        console.error(`[llm:request] POST ${baseUrl}/v1/messages`);
        console.error(`[llm:request] ${JSON.stringify(body)}`);
        console.error(
          `[llm:request] resolved metadata: maxOutputTokens=${String(maxOutputTokens)} hasVision=${String(hasVision)}`
        );
      }

      let response: Response;
      try {
        response = await fetch(baseUrl + '/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': config.apiKey,
            'anthropic-version': config.apiVersion ?? '2023-06-01',
            ...config.headers,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new DroneLlmError(
          `Anthropic request failed for model ${model}: ${message}`,
          { retryable: false }
        );
      }

      if (!response.ok) {
        let errorBody: string;
        try {
          errorBody = await response.text();
        } catch {
          errorBody = '(could not read response body)';
        }
        if (debug) {
          console.error(
            `[llm:response] ${response.status} ${response.statusText}`
          );
          console.error(`[llm:response] ${errorBody}`);
        }
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get('retry-after') ?? undefined
        );
        throw new DroneLlmError(
          `Anthropic API error (${response.status}): ${errorBody}`,
          {
            status: response.status,
            retryAfterMs,
            retryable: isTransientStatus(response.status),
            body: errorBody,
          }
        );
      }

      let data;
      try {
        if (onDelta && response.body) {
          const accumulated = await accumulateAnthropicStream(
            response.body,
            onDelta
          );
          return fromAnthropicResponse(accumulated);
        }
        const responseText = await response.text();
        if (debug) {
          console.error(
            `[llm:response] ${response.status} ${response.statusText}`
          );
          console.error(`[llm:response] ${responseText}`);
        }
        data = JSON.parse(responseText);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new DroneLlmError(`Anthropic returned invalid JSON: ${message}`, {
          retryable: false,
        });
      }

      return fromAnthropicResponse(data);
    },
    supportsImagesInToolResults: true,
  };
}

export async function discoverAnthropicModels(): Promise<DiscoveredModel[]> {
  // No public list endpoint — supply the known vision-capable families with
  // conservative context windows. User declarations override per-key.
  return [
    { id: 'claude-haiku-4-5', hasVision: true, supportsTools: true },
    { id: 'claude-sonnet-4-6', hasVision: true, supportsTools: true },
    { id: 'claude-opus-4-8', hasVision: true, supportsTools: true },
  ];
}

type AnthropicStreamEvent = {
  type: string;
  index?: number;
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  usage?: { input_tokens?: number; output_tokens?: number };
  content_block?: { type: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
  };
};

/**
 * Rebuild one AnthropicChatResponse from an SSE stream, forwarding text and
 * thinking increments to `onDelta`. Partial tool-input JSON is accumulated
 * per block (not emitted). Input tokens arrive on `message_start`, output
 * tokens on `message_delta`.
 */
export async function accumulateAnthropicStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: DroneStreamDelta) => void
): Promise<AnthropicChatResponse> {
  const id = '';
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  type AccumBlock = AnthropicChatResponse['content'][number] & {
    __partialJson?: string;
  };
  const blocks: AccumBlock[] = [];

  for await (const event of parseSseStream(body)) {
    let parsed: AnthropicStreamEvent;
    try {
      parsed = JSON.parse(event.data) as AnthropicStreamEvent;
    } catch {
      continue;
    }
    const type = event.event ?? parsed.type;
    if (type === 'message_start') {
      inputTokens = parsed.message?.usage?.input_tokens ?? inputTokens;
      continue;
    }
    if (type === 'message_delta') {
      outputTokens = parsed.usage?.output_tokens ?? outputTokens;
      continue;
    }
    if (type === 'content_block_start') {
      const block = parsed.content_block;
      if (!block) continue;
      if (block.type === 'tool_use') {
        blocks[parsed.index ?? blocks.length] = {
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: {},
        };
      } else {
        blocks[parsed.index ?? blocks.length] = {
          type: block.type,
          text: '',
        };
      }
      continue;
    }
    if (type === 'content_block_delta') {
      const delta = parsed.delta;
      if (!delta) continue;
      const index = parsed.index ?? 0;
      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        const block = blocks[index] ?? { type: 'text', text: '' };
        block.text = (block.text ?? '') + delta.text;
        blocks[index] = block;
        onDelta({ channel: 'content', text: delta.text });
      } else if (
        delta.type === 'thinking_delta' &&
        typeof delta.thinking === 'string'
      ) {
        const block = blocks[index] ?? { type: 'thinking', text: '' };
        block.text = (block.text ?? '') + delta.thinking;
        blocks[index] = block;
        onDelta({ channel: 'reasoning', text: delta.thinking });
      } else if (
        delta.type === 'input_json_delta' &&
        typeof delta.partial_json === 'string'
      ) {
        const block = blocks[index];
        if (block && block.type === 'tool_use') {
          block.__partialJson =
            (block.__partialJson ?? '') + delta.partial_json;
        }
      }
    }
  }

  const content = blocks
    .filter((block): block is NonNullable<typeof block> => Boolean(block))
    .map(block => {
      if (block.type === 'tool_use' && block.__partialJson) {
        try {
          block.input = JSON.parse(block.__partialJson) as Record<
            string,
            unknown
          >;
        } catch {
          block.input = {};
        }
      }
      return block;
    });

  const usage =
    inputTokens !== undefined || outputTokens !== undefined
      ? { input_tokens: inputTokens ?? 0, output_tokens: outputTokens ?? 0 }
      : undefined;

  return {
    id,
    type: 'message',
    role: 'assistant',
    content,
    ...(usage ? { usage } : {}),
  };
}
