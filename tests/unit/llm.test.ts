import { type IncomingMessage, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type LlmConfig, IntentSchema, createLlm, emptyIntent } from '@twiggy/agent';

/**
 * A stub HTTP endpoint checks the bytes each adapter sends and how it reads
 * replies. It is not a model, and no figure from here is reported anywhere.
 */
let server: Server | undefined;
afterEach(() => new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined))));

interface Seen {
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, any>;
}
async function endpoint(reply: (seen: Seen, call: number) => { status?: number; json: unknown } | 'hang') {
  const seen: Seen[] = [];
  server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push({ path: req.url!, headers: req.headers, body: JSON.parse(raw) });
    const answer = reply(seen.at(-1)!, seen.length);
    if (answer === 'hang') return;
    res.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer.json));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const base: Omit<LlmConfig, 'provider'> = { effort: 'low', timeoutMs: 2000, apiKey: 'test-key-not-real' };
const Dish = z.object({ dish: z.string().max(80) });
const ask = { system: 'sys', user: 'hello', schema: Dish, name: 'dish' };
const tool = { name: 'add_to_cart', description: 'Add', schema: { type: 'object', properties: { dish_id: { type: 'string' } } } };

const message = (content: unknown[], stop: string) => ({
  json: {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason: stop, stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
});

describe('Anthropic adapter', () => {
  it('asks for structured output, avoids retired parameters, and prices the reply', async () => {
    const { seen, url } = await endpoint(() => message([{ type: 'text', text: '{"dish":"idli"}' }], 'end_turn'));
    const llm = createLlm({ ...base, provider: 'anthropic', baseUrl: url });
    const { value, usage } = await llm.structured(ask);
    expect(value).toEqual({ dish: 'idli' });
    expect(usage).toEqual({ inputTokens: 1000, outputTokens: 100, costUsd: (1000 * 4 + 100 * 20) / 1e6 });
    const { body, headers, path } = seen[0]!;
    expect(path).toMatch(/^\/v1\/messages/);
    expect(headers.authorization).toBe('Bearer test-key-not-real');
    expect(body).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'low', format: { type: 'json_schema' } } });
    for (const name of ['temperature', 'top_p', 'top_k', 'tool_choice']) expect(body).not.toHaveProperty(name);
  });

  it('never forces a tool, runs none on a partial reply, and replays its own blocks unchanged', async () => {
    const native = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'tool_use', id: 'tu_1', name: 'add_to_cart', input: { dish_id: 'D1' } },
    ];
    const { seen, url } = await endpoint((_, call) => message(native, call === 1 ? 'tool_use' : 'max_tokens'));
    const llm = createLlm({ ...base, provider: 'anthropic', baseUrl: url });
    const first = await llm.callTools({ system: 'sys', tools: [tool], messages: [{ role: 'user', text: 'go' }] });
    expect(first.calls).toEqual([{ id: 'tu_1', name: 'add_to_cart', input: { dish_id: 'D1' } }]);
    expect(seen[0]!.body.tool_choice.type).toBe('auto');
    const second = await llm.callTools({
      system: 'sys', tools: [tool],
      messages: [
        { role: 'user', text: 'go' },
        { role: 'assistant', native: first.native },
        { role: 'tool', results: [{ id: 'tu_1', content: 'no', isError: true }] },
      ],
    });
    expect(second.calls).toEqual([]);
    expect(seen[1]!.body.messages[1]).toEqual({ role: 'assistant', content: native });
    expect(seen[1]!.body.messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_1', is_error: true });
  });

  it.each([
    ['refusal', 'refused'],
    ['schema_enforcement_failed', 'malformed'],
    ['max_tokens', 'truncated'],
  ])('turns stop reason %s into a typed failure', async (stop, failure) => {
    const { url } = await endpoint(() => message([{ type: 'text', text: '{"dish":"id' }], stop));
    await expect(createLlm({ ...base, provider: 'anthropic', baseUrl: url }).structured(ask)).rejects.toMatchObject({
      failure, usage: { inputTokens: 1000, outputTokens: 100 },
    });
  });

  it('reports an outage as unavailable without leaking the key', async () => {
    const { url } = await endpoint(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'bad test-key-not-real' } } }));
    const error = await createLlm({ ...base, provider: 'anthropic', baseUrl: url }).structured(ask).catch((e: Error) => e);
    expect(error).toMatchObject({ failure: 'unavailable', message: 'Model request failed with HTTP 401.' });
  });
});

describe('OpenAI-compatible adapter', () => {
  const chat = (content: unknown, usage: unknown = { prompt_tokens: 50, completion_tokens: 7 }) => ({ json: { choices: [{ message: content }], usage } });
  const config = (url: string): LlmConfig => ({ ...base, provider: 'openai-compatible', baseUrl: `${url}/v1`, model: 'local' });

  it('sends a JSON schema and leaves the price unknown', async () => {
    const { seen, url } = await endpoint(() => chat({ role: 'assistant', content: '{"dish":"idli"}' }));
    const { value, usage } = await createLlm(config(url)).structured(ask);
    expect(value).toEqual({ dish: 'idli' });
    expect(usage).toEqual({ inputTokens: 50, outputTokens: 7, costUsd: null });
    expect(seen[0]).toMatchObject({ path: '/v1/chat/completions', body: { response_format: { type: 'json_schema' } } });
    // Length limits stall local grammar engines, so they are checked after the reply instead.
    expect(JSON.stringify(seen[0]!.body)).not.toContain('maxLength');
  });

  it('keeps list limits, so a reply cannot repeat one entry for ever', async () => {
    const { seen, url } = await endpoint(() => chat({ content: JSON.stringify(emptyIntent('browse')) }));
    await createLlm(config(url)).structured({ ...ask, schema: IntentSchema });
    const { properties } = seen[0]!.body.response_format.json_schema.schema;
    expect(properties).toMatchObject({ items: { maxItems: 4 }, avoid: { maxItems: 10 }, preferences: { maxItems: 3 } });
  });

  it('knows a reply that ran out of room, and counts what it cost', async () => {
    const { url } = await endpoint(() => ({
      json: { choices: [{ message: { content: '{"dish":"id' }, finish_reason: 'length' }], usage: { prompt_tokens: 50, completion_tokens: 700 } },
    }));
    await expect(createLlm(config(url)).structured(ask)).rejects.toMatchObject({
      failure: 'truncated', usage: { inputTokens: 50, outputTokens: 700, costUsd: null },
    });
  });

  it('uses configured prices and admits missing usage', async () => {
    const { url } = await endpoint((_, call) => chat({ content: '{"dish":"idli"}' }, call === 1 ? undefined : null));
    const llm = createLlm({ ...config(url), inputPricePerMTok: 1, outputPricePerMTok: 2 });
    expect((await llm.structured(ask)).usage.costUsd).toBeCloseTo((50 + 14) / 1e6);
    expect((await llm.structured(ask)).usage).toEqual({ inputTokens: null, outputTokens: null, costUsd: null });
  });

  it('hands broken tool arguments to the loop instead of crashing', async () => {
    const { url } = await endpoint(() => chat({ tool_calls: [{ id: 'c', function: { name: 'add_to_cart', arguments: '{bad' } }] }));
    const { calls } = await createLlm(config(url)).callTools({ system: '', tools: [tool], messages: [{ role: 'user', text: 'x' }] });
    expect(calls).toEqual([{ id: 'c', name: 'add_to_cart', input: null }]);
  });

  it.each([
    ['not JSON', () => chat({ content: 'sure!' }), 'malformed'],
    ['wrong shape', () => chat({ content: '{"x":1}' }), 'malformed'],
    ['server error', () => ({ status: 500, json: {} }), 'unavailable'],
    ['no answer', () => 'hang' as const, 'unavailable'],
  ])('types a failure: %s', async (_, reply, failure) => {
    const { url } = await endpoint(reply);
    await expect(createLlm({ ...config(url), timeoutMs: 1000 }).structured(ask)).rejects.toMatchObject({ failure });
    server!.closeAllConnections();
  });
});

describe('values a local engine cannot limit', () => {
  const read = async (reply: object) => {
    const { url } = await endpoint(() => ({
      json: { choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
    }));
    const llm = createLlm({ ...base, provider: 'openai-compatible', baseUrl: url, model: 'local' });
    return (await llm.structured({ ...ask, schema: IntentSchema })).value;
  };
  const said = { ...emptyIntent('browse'), spice: 'spicy' as const, max_total: 300 };

  it('treats an out-of-range value as not said and keeps the rest', async () => {
    expect(await read({ ...said, quantity: 0, option_number: 42, max_minutes: 9999 })).toEqual(said);
  });
  it('keeps the allowed number of list entries', async () => {
    const all = ['light', 'breakfast', 'lunch', 'snack', 'dinner'];
    expect((await read({ ...said, preferences: all })).preferences).toEqual(all.slice(0, 3));
  });
  it('still rejects a wrong name or type', async () => {
    await expect(read({ ...said, goal: 'place_order' })).rejects.toThrow(/schema/);
    server!.close();
    await expect(read({ ...said, quantity: 'two', option_number: 0 })).rejects.toThrow(/schema/);
  });
});
