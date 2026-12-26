import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

/** One adapter interface. Everything the agent needs from a model goes through it. */

export interface Usage {
  /** null when the provider did not report it. Never estimated. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** null when no price is known for the model. */
  costUsd: number | null;
}

export interface LlmTool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}
export interface LlmToolCall {
  id: string;
  name: string;
  input: unknown;
}
export type LlmMessage =
  | { role: 'user'; text: string }
  /** `native` is the provider's own message, replayed unchanged. */
  | { role: 'assistant'; native: unknown }
  | { role: 'tool'; results: { id: string; content: string; isError: boolean }[] };

export interface StructuredRequest<T extends z.ZodType> {
  system: string;
  user: string;
  schema: T;
  name: string;
}
export interface ToolRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmTool[];
}

export interface LlmProvider {
  readonly model: string;
  structured<T extends z.ZodType>(request: StructuredRequest<T>): Promise<{ value: z.infer<T>; usage: Usage }>;
  callTools(request: ToolRequest): Promise<{ calls: LlmToolCall[]; native: unknown; usage: Usage }>;
}

/** `truncated` means the reply ran out of room. Asking again costs the same and usually ends the same. */
export type LlmFailure = 'unavailable' | 'malformed' | 'truncated' | 'refused';
export class LlmError extends Error {
  readonly failure: LlmFailure;
  /** Tokens spent on a reply that could not be used. They still count. */
  readonly usage: Usage | null;
  constructor(failure: LlmFailure, message: string, usage: Usage | null = null) {
    super(message);
    this.name = 'LlmError';
    this.failure = failure;
    this.usage = usage;
  }
}

export interface LlmConfig {
  provider: 'anthropic' | 'openai-compatible';
  model?: string | undefined;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  effort: 'low' | 'medium' | 'high';
  timeoutMs: number;
  inputPricePerMTok?: number | undefined;
  outputPricePerMTok?: number | undefined;
}

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Anthropic first-party list prices in USD per million tokens, read on 2026-12-10. */
export const PRICE_BASIS = 'Anthropic list prices, 2026-12-10';
const LIST_PRICES: Readonly<Record<string, readonly [input: number, output: number]>> = {
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-6': [2, 10],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
};

function priceFor(config: LlmConfig, model: string): Price | null {
  if (config.inputPricePerMTok !== undefined && config.outputPricePerMTok !== undefined) {
    const { inputPricePerMTok: input, outputPricePerMTok: output } = config;
    return { input, output, cacheRead: input, cacheWrite: input };
  }
  const listed = config.provider === 'anthropic' ? LIST_PRICES[model] : undefined;
  // Cached tokens are billed here at the full input rate, so the figure is an upper bound.
  return listed ? { input: listed[0], output: listed[1], cacheRead: listed[0], cacheWrite: listed[0] * 1.25 } : null;
}

const cost = (price: Price | null, input: number, output: number, cacheRead = 0, cacheWrite = 0): number | null =>
  price && (input * price.input + output * price.output + cacheRead * price.cacheRead + cacheWrite * price.cacheWrite) / 1e6;

/* ---------- Anthropic ---------- */

class AnthropicProvider implements LlmProvider {
  readonly model: string;
  readonly #client: Anthropic;
  readonly #config: LlmConfig;
  readonly #price: Price | null;

  constructor(config: LlmConfig) {
    this.model = config.model ?? 'claude-opus-5-6';
    this.#config = config;
    this.#price = priceFor(config, this.model);
    this.#client = new Anthropic({
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
      timeout: config.timeoutMs,
      maxRetries: 1,
    });
  }

  /** Haiku 4.5 and older reject the effort setting. */
  get #effort() {
    return /-4-5$|-4-1$|claude-3/.test(this.model) ? {} : { effort: this.#config.effort };
  }

  #usage(usage: Anthropic.Usage): Usage {
    const read = usage.cache_read_input_tokens ?? 0;
    const write = usage.cache_creation_input_tokens ?? 0;
    return {
      inputTokens: usage.input_tokens + read + write,
      outputTokens: usage.output_tokens,
      costUsd: cost(this.#price, usage.input_tokens, usage.output_tokens, read, write),
    };
  }

  #system = (text: string): Anthropic.TextBlockParam[] => [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];

  async structured<T extends z.ZodType>({ system, user, schema }: StructuredRequest<T>) {
    const reply = await guard(() =>
      this.#client.messages.create({
        model: this.model,
        max_tokens: 4000,
        system: this.#system(system),
        messages: [{ role: 'user', content: user }],
        output_config: { ...this.#effort, format: zodOutputFormat(schema) },
      }),
    );
    const usage = this.#usage(reply.usage);
    if (reply.stop_reason === 'refusal') throw new LlmError('refused', 'The model declined to answer.', usage);
    if (reply.stop_reason !== 'end_turn') {
      throw new LlmError(reply.stop_reason === 'max_tokens' ? 'truncated' : 'malformed', `The model stopped early: ${reply.stop_reason}`, usage);
    }
    const text = reply.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    return { value: readJson(schema, text, usage), usage };
  }

  async callTools({ system, messages, tools }: ToolRequest) {
    const reply = await guard(() =>
      this.#client.messages.create({
        model: this.model,
        max_tokens: 4000,
        system: this.#system(system),
        // Forced tool_choice is rejected by current models, so the prompt asks for the call.
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.schema as Anthropic.Tool.InputSchema,
        })),
        messages: messages.map((message): Anthropic.MessageParam => {
          if (message.role === 'user') return { role: 'user', content: message.text };
          if (message.role === 'assistant') {
            return { role: 'assistant', content: message.native as Anthropic.ContentBlockParam[] };
          }
          return {
            role: 'user',
            content: message.results.map((result) => ({
              type: 'tool_result',
              tool_use_id: result.id,
              content: result.content,
              is_error: result.isError,
            })),
          };
        }),
        output_config: this.#effort,
      }),
    );
    if (reply.stop_reason === 'refusal') throw new LlmError('refused', 'The model declined to answer.', this.#usage(reply.usage));
    // Only run tools when the model finished asking for them.
    const calls =
      reply.stop_reason === 'tool_use'
        ? reply.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, name: block.name, input: block.input }] : []))
        : [];
    return { calls, native: reply.content, usage: this.#usage(reply.usage) };
  }
}

function readJson<T extends z.ZodType>(schema: T, text: string, usage: Usage): z.infer<T> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LlmError('malformed', 'The model reply was not JSON.', usage);
  }
  let parsed = schema.safeParse(value);
  if (!parsed.success && parsed.error.issues.every((issue) => dropOutOfRange(value, issue))) parsed = schema.safeParse(value);
  if (!parsed.success) throw new LlmError('malformed', 'The model reply did not match the schema.', usage);
  return parsed.data;
}

/**
 * Local engines enforce the shape of a reply but not its ranges, so "quantity": 0
 * can arrive. That one value becomes null, which means "not said". Wrong types
 * and wrong names still reject the whole reply.
 */
function dropOutOfRange(value: unknown, issue: z.core.$ZodIssue): boolean {
  if (issue.code !== 'too_small' && issue.code !== 'too_big') return false;
  const last = issue.path.at(-1);
  const parent = issue.path.slice(0, -1).reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown> | undefined)?.[key], value);
  if (last === undefined || typeof parent !== 'object' || parent === null) return false;
  const holder = parent as Record<PropertyKey, unknown>;
  const found = holder[last];
  holder[last] = Array.isArray(found) && issue.code === 'too_big' ? found.slice(0, Number(issue.maximum)) : null;
  return true;
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Anthropic.APIError) {
      throw new LlmError('unavailable', `Model request failed${error.status ? ` with HTTP ${error.status}` : ''}.`);
    }
    throw new LlmError('malformed', 'The model reply could not be read.');
  }
}

/* ---------- OpenAI-compatible endpoints, such as a local Ollama ---------- */

const ChatReply = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({
          role: z.string().optional(),
          content: z.string().nullish(),
          tool_calls: z
            .array(z.object({ id: z.string().optional(), function: z.object({ name: z.string(), arguments: z.string() }) }))
            .nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).nullish(),
});

const SIZE_LIMITS = new Set(['$schema', 'maxLength', 'minLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']);
/**
 * Local servers compile a schema into a grammar, and text length limits make
 * that grammar so large that sampling crawls. Zod checks those afterwards.
 * List limits stay: they are cheap, and without one a small model can repeat
 * the same entry until it runs out of room.
 */
function shapeOnly(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(shapeOnly);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(Object.entries(node).flatMap(([key, value]) => (SIZE_LIMITS.has(key) ? [] : [[key, shapeOnly(value)]])));
}

class OpenAiCompatibleProvider implements LlmProvider {
  readonly model: string;
  readonly #config: LlmConfig;
  readonly #price: Price | null;

  constructor(config: LlmConfig) {
    if (!config.baseUrl || !config.model) throw new Error('openai-compatible needs LLM_BASE_URL and LLM_MODEL.');
    this.model = config.model;
    this.#config = config;
    this.#price = priceFor(config, this.model);
  }

  async #send(body: Record<string, unknown>) {
    let response: Response;
    let json: unknown;
    try {
      response = await fetch(`${this.#config.baseUrl!.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.#config.apiKey ? { Authorization: `Bearer ${this.#config.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: this.model, temperature: 0, max_tokens: 700, ...body }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
      });
      json = await response.json();
    } catch {
      throw new LlmError('unavailable', 'The model endpoint did not answer in time.');
    }
    if (!response.ok) throw new LlmError('unavailable', `Model request failed with HTTP ${response.status}.`);
    const parsed = ChatReply.safeParse(json);
    if (!parsed.success) throw new LlmError('malformed', 'The model endpoint sent an unexpected reply.');
    const { usage } = parsed.data;
    return {
      message: parsed.data.choices[0]!.message,
      cut: parsed.data.choices[0]!.finish_reason === 'length',
      native: (json as { choices: { message: unknown }[] }).choices[0]!.message,
      usage: {
        inputTokens: usage?.prompt_tokens ?? null,
        outputTokens: usage?.completion_tokens ?? null,
        costUsd: usage ? cost(this.#price, usage.prompt_tokens, usage.completion_tokens) : null,
      } satisfies Usage,
    };
  }

  async structured<T extends z.ZodType>({ system, user, schema, name }: StructuredRequest<T>) {
    const { message, usage, cut } = await this.#send({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_schema', json_schema: { name, strict: true, schema: shapeOnly(z.toJSONSchema(schema)) } },
    });
    if (cut) throw new LlmError('truncated', 'The model reply ran out of room.', usage);
    return { value: readJson(schema, message.content ?? '', usage), usage };
  }

  async callTools({ system, messages, tools }: ToolRequest) {
    const { message, native, usage } = await this.#send({
      messages: [
        { role: 'system', content: system },
        ...messages.flatMap((entry): unknown[] => {
          if (entry.role === 'user') return [{ role: 'user', content: entry.text }];
          if (entry.role === 'assistant') return [entry.native];
          return entry.results.map((result) => ({ role: 'tool', tool_call_id: result.id, content: result.content }));
        }),
      ],
      tools: tools.map((tool) => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.schema },
      })),
    });
    const calls = (message.tool_calls ?? []).map((call, index): LlmToolCall => {
      let input: unknown = null;
      try {
        input = JSON.parse(call.function.arguments);
      } catch {
        // Left as null. The loop reports it to the model as invalid input.
      }
      return { id: call.id ?? `call_${index}`, name: call.function.name, input };
    });
    return { calls, native, usage };
  }
}

export const createLlm = (config: LlmConfig): LlmProvider =>
  config.provider === 'anthropic' ? new AnthropicProvider(config) : new OpenAiCompatibleProvider(config);
