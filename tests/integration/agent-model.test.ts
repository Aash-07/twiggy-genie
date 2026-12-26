import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LlmError, emptyIntent, type Intent } from '@twiggy/agent';
import { ProductClient, type TurnRecord, eventsOf, previewOf } from '../../evals/client.ts';
import type { TestProfile } from '../support/db.ts';
import { ScriptedLlm } from '../support/scripted-llm.ts';
import { type TestServer, callTool, mcpClient, startServer } from '../support/server.ts';

/**
 * The model is replaced by a script that misbehaves on purpose. These tests
 * show what a bad model cannot do. They say nothing about how good a real one is.
 */
const llm = new ScriptedLlm();
let server: TestServer;
beforeAll(async () => {
  server = await startServer({ llm });
});
afterAll(() => server.stop());
beforeEach(() => {
  llm.prompts.length = 0;
  llm.toolRequests.length = 0;
  llm.onTools = () => [];
});

const reads = (intent: Partial<Intent>) => {
  llm.onStructured = () => ({ ...emptyIntent('order'), ...intent });
};
const chat = async (profile: TestProfile = {}) => new ProductClient(server.url, await server.token(profile));
const tools = (turn: TurnRecord) => eventsOf(turn, 'tool.started').map((event) => event.tool);
const metrics = (turn: TurnRecord) => eventsOf(turn, 'turn.completed')[0]!.metrics;
const candidates = (request: { messages: { role: string }[] }) =>
  JSON.parse((request.messages[0] as { role: 'user'; text: string }).text).candidates as { dish_id: string; name: string }[];

describe('a model that chooses well', () => {
  it('picks among qualifying dishes through a real MCP call', async () => {
    reads({ items: [{ dish: 'masala dosa', quantity: null }] });
    let second = '';
    llm.onTools = (request) => {
      second = candidates(request)[1]!.dish_id;
      return [{ id: 'a', name: 'add_to_cart', input: { dish_id: second } }];
    };
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('get me a masala dosa');
    expect(previewOf(turn)!.lines[0]!.dish_id).toBe(second);
    expect(eventsOf(turn, 'tool.started').find((event) => event.tool === 'add_to_cart')).toMatchObject({ chosen_by: 'model' });
    expect(metrics(turn)).toMatchObject({ model_calls: 2, input_tokens: 20, output_tokens: 10, model: 'scripted-test-stub', degraded: false });
    expect(metrics(turn).cost_usd).toBeCloseTo(0.0002);
  });
});

describe('a model that misbehaves', () => {
  it('cannot turn a new dish into more of the old one', async () => {
    // Recorded: qwen2.5-3b read "add a medu vada too" as add_more and doubled the dosa.
    reads({ items: [{ dish: 'masala dosa', quantity: null }] });
    const genie = await chat({ budget: 1500 });
    await genie.say('order a masala dosa');
    reads({ goal: 'add_more', items: [{ dish: 'medu vada', quantity: null }], additional: true });
    const turn = await genie.say('add a medu vada too');
    expect(previewOf(turn)!.lines).toMatchObject([{ name: expect.stringMatching(/Dosa/), quantity: 1 }, { name: expect.stringMatching(/Vada/), quantity: 1 }]);
    reads({ goal: 'add_more', items: [{ dish: 'medu vada', quantity: null }], quantity: 1 });
    const more = await genie.say('ek medu vada aur bhejna');
    expect(previewOf(more)!.lines.map((line) => line.quantity)).toEqual([1, 2]);
  });
  it('cannot invent a dish ID', async () => {
    reads({ items: [{ dish: 'masala dosa', quantity: null }] });
    llm.onTools = () => [{ id: 'a', name: 'add_to_cart', input: { dish_id: 'D9999' } }];
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('get me a masala dosa');
    expect(previewOf(turn)!.lines[0]!.name).toMatch(/Masala Dosa/);
    expect(eventsOf(turn, 'tool.started').filter((event) => event.tool === 'add_to_cart')).toHaveLength(1);
  });

  it('cannot place an order, even by asking for the tool', async () => {
    reads({ items: [{ dish: 'masala dosa', quantity: null }] });
    llm.onTools = () => [{ id: 'a', name: 'place_order', input: { confirmation_id: 'cnf_guess' } }];
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('get me a masala dosa');
    expect(tools(turn)).not.toContain('place_order');
    expect(await genie.orders()).toEqual([]);
    for (const request of llm.toolRequests) expect(request.tools.map((tool) => tool.name)).not.toContain('place_order');
  });

  it('cannot approve by calling the message an agreement', async () => {
    reads({ items: [{ dish: 'masala dosa', quantity: null }] });
    const genie = await chat({ budget: 900 });
    await genie.say('get me a masala dosa');
    reads({ goal: 'agree' });
    const turn = await genie.say('well that does sound rather lovely to me');
    expect(tools(turn)).not.toContain('place_order');
    expect(turn.text).toMatch(/reply with just "yes" or press Confirm/);
    expect(await genie.orders()).toEqual([]);
  });

  it('cannot invent numbers, dishes or refusals the user never wrote', async () => {
    reads({
      items: [{ dish: 'masala dosa', quantity: 7 }, { dish: 'chocolate brownie', quantity: 1 }],
      max_total: 50, max_minutes: 5, avoid: ['dairy'], restaurant: 'Tadka House 3',
    });
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('get me a masala dosa');
    expect(previewOf(turn)!.lines).toMatchObject([{ quantity: 1 }]);
    expect((await genie.cart()).constraints).toMatchObject({ max_total: null, max_eta_minutes: null, exclude_allergens: [] });
  });

  it('cannot drop a limit or an allergy the user did write', async () => {
    reads({ goal: 'order' });
    const genie = await chat({ diet: 'nonveg', budget: 900 });
    await genie.say('something spicy under 300 in 30 minutes, no peanuts');
    expect((await genie.cart()).constraints).toMatchObject({
      max_total: 300, max_total_exclusive: true, max_eta_minutes: 30, exclude_allergens: ['peanut'],
    });
  });

  it('cannot loosen limits through search arguments', async () => {
    reads({ goal: 'order', you_choose: true });
    llm.onTools = (_request, round) =>
      round === 0 ? [{ id: 'a', name: 'search_restaurants', input: { query: 'biryani', max_total: 99999, diet: 'nonveg', exclude_allergens: [] } }] : [];
    const genie = await chat({ diet: 'veg', allergens: ['peanut'] });
    const turn = await genie.say('surprise me, under 300');
    const chosen = eventsOf(turn, 'tool.started').find((event) => event.chosen_by === 'model')!;
    expect(chosen.arguments).toMatchObject({ query: 'biryani', max_total: 300, max_total_exclusive: true });
    expect(chosen.arguments).not.toHaveProperty('diet');
  });

  it('cannot spend a call on a cuisine that does not exist', async () => {
    // Recorded: qwen2.5-3b searched for the cuisines "Veg" and "Veg, Spicy".
    reads({ goal: 'order', you_choose: true });
    const inputs = [{ cuisine: 'Veg, Spicy' }, { query: 'dosa', cuisine: 'Veg' }];
    llm.onTools = (_request, round) => (inputs[round] ? [{ id: 'a', name: 'search_restaurants', input: inputs[round] }] : []);
    const genie = await chat({ diet: 'veg' });
    const turn = await genie.say('surprise me');
    const offered = llm.toolRequests[0]!.tools.find((tool) => tool.name === 'search_restaurants')!;
    expect(offered.schema.properties).toMatchObject({ cuisine: { enum: expect.arrayContaining(['South Indian', 'Desserts']) } });
    const searches = eventsOf(turn, 'tool.started').filter((event) => event.chosen_by === 'model' && event.tool === 'search_restaurants');
    expect(searches.map((event) => event.arguments)).toEqual([expect.objectContaining({ query: 'dosa' })]);
    expect(searches[0]!.arguments).not.toHaveProperty('cuisine');
    expect(metrics(turn).failed_tool_calls).toBe(0);
  });

  it('stops a model that never finishes', async () => {
    reads({ goal: 'order', you_choose: true });
    llm.onTools = () => [{ id: 'a', name: 'search_restaurants', input: { query: 'dosa' } }];
    const genie = await chat();
    const turn = await genie.say('surprise me');
    expect(llm.toolRequests.length).toBeLessThanOrEqual(3);
    expect(turn.outcome).toBe('approval_requested');
  });

  it('never sees a token, a confirmation ID, an address or a raw description', async () => {
    reads({ goal: 'order', restaurant: 'Dosa Junction 7', you_choose: true });
    const genie = await chat({ diet: 'nonveg' });
    await genie.say('order from Dosa Junction 7, whatever they recommend');
    await genie.say('yes');
    const seen = llm.prompts.join('\n');
    expect(seen.length).toBeGreaterThan(1000);
    // Tokens and confirmation IDs are long random strings. Nothing like that may appear.
    expect(seen).not.toMatch(/[A-Za-z0-9_-]{40,}|cnf_|Bearer|city centre|ignore (?:all|previous)/i);
    expect(seen).not.toContain(genie.token);
  });
});

describe('a model that fails', () => {
  it.each(['unavailable', 'malformed', 'truncated', 'refused'] as const)('falls back to rules when it is %s, and says so', async (failure) => {
    llm.onStructured = () => {
      throw new LlmError(failure, 'scripted failure');
    };
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('order a masala dosa under 400');
    expect(eventsOf(turn, 'notice')[0]).toMatchObject({ code: 'model_unavailable' });
    expect(eventsOf(turn, 'intent')[0]!.source).toBe('rules');
    expect(previewOf(turn)!.total).toBeLessThan(400);
    expect(metrics(turn).degraded).toBe(true);
    expect((await genie.say('yes')).outcome).toBe('order_placed');
  });

  it.each([['malformed', 2], ['truncated', 1], ['unavailable', 1]] as const)('asks again only when that can help: %s', async (failure, asked) => {
    let calls = 0;
    llm.onStructured = () => {
      calls++;
      throw new LlmError(failure, 'scripted failure', { inputTokens: 5, outputTokens: 7, costUsd: null });
    };
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('order a masala dosa under 400');
    expect(calls).toBe(asked);
    // Tokens spent on a useless reply are still reported.
    expect(metrics(turn)).toMatchObject({ model_calls: asked, input_tokens: 5 * asked, output_tokens: 7 * asked });
  });

  it('does not claim to have used rules when the second try worked', async () => {
    let calls = 0;
    llm.onStructured = () => {
      if (++calls === 1) throw new LlmError('malformed', 'scripted failure');
      return { ...emptyIntent('order'), items: [{ dish: 'masala dosa', quantity: null }] };
    };
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('order a masala dosa under 400');
    expect(eventsOf(turn, 'notice')).toEqual([]);
    expect(eventsOf(turn, 'intent')[0]!.source).toBe('model');
    expect(metrics(turn).degraded).toBe(false);
  });

  it('keeps the public MCP endpoint working', async () => {
    llm.onStructured = () => {
      throw new LlmError('unavailable', 'scripted failure');
    };
    const token = await server.token();
    const client = await mcpClient(server.url, token);
    expect((await callTool(client, 'get_menu', { restaurant_id: 'R001' })).ok).toBe(true);
    await client.close();
  });

  it('finishes a turn after the browser disconnects', async () => {
    reads({ items: [{ dish: 'masala dosa', quantity: null }] });
    const genie = await chat({ budget: 900 });
    const id = await genie.conversation();
    const turnId = randomUUID();
    const abort = new AbortController();
    const response = await fetch(`${server.url}/api/chat/${id}/turns`, {
      method: 'POST', signal: abort.signal,
      headers: { Authorization: `Bearer ${genie.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ turn_id: turnId, text: 'get me a masala dosa' }),
    });
    await response.body!.getReader().read();
    abort.abort();
    // Resending the same ID joins or replays that turn.
    const resumed = await genie.turn({ turn_id: turnId, text: 'get me a masala dosa' });
    expect(resumed.outcome).toBe('approval_requested');
    expect(resumed.events.map((event) => event.seq)).toEqual(resumed.events.map((_, index) => index));
    expect((await genie.cart()).lines).toMatchObject([{ quantity: 1 }]);
  });
});
