import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CartView, type GetMenuResult, type OrderView, type PlaceOrderResult, type PreviewResult, type SearchRestaurantsResult, TOOL_NAMES } from '@twiggy/contracts';
import { type TestServer, callTool, mcpClient, startServer } from '../support/server.ts';

let server: TestServer;
beforeAll(async () => {
  server = await startServer();
});
afterAll(() => server.stop());

const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${server.url}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const initialize = (protocolVersion: string = LATEST_PROTOCOL_VERSION) => ({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion, capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
});

describe('protocol', () => {
  it('negotiates the version the client supports', async () => {
    const Authorization = `Bearer ${await server.token()}`;
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26']) {
      const reply = await rpc(initialize(version), { Authorization });
      expect(reply.headers.get('content-type')).toContain('application/json');
      expect(((await reply.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe(version);
    }
  });

  it('answers with protocol errors, never HTML', async () => {
    const none = await rpc(initialize());
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toContain('Bearer');
    expect(await none.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32001 } });
    expect((await rpc(initialize(), { Authorization: 'Bearer twg_wrong-token' })).status).toBe(401);
    const get = await fetch(`${server.url}/mcp`);
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect(await get.json()).toMatchObject({ jsonrpc: '2.0' });
    const Authorization = `Bearer ${await server.token()}`;
    expect(await (await rpc('{bad', { Authorization })).json()).toMatchObject({ error: { code: -32700 } });
    expect((await rpc(initialize(), { Authorization, Accept: 'text/html' })).status).toBe(406);
  });

  it('checks Origin only when a browser sends one', async () => {
    const Authorization = `Bearer ${await server.token()}`;
    expect((await rpc(initialize(), { Authorization, Origin: 'https://evil.example' })).status).toBe(403);
    const inspector = await rpc(initialize(), { Authorization, Origin: 'http://localhost:6274' });
    expect(inspector.status).toBe(200);
    expect(inspector.headers.get('access-control-allow-origin')).toBe('http://localhost:6274');
  });

  it('lists the required tools with strict schemas and useful descriptions', async () => {
    const client = await mcpClient(server.url, await server.token());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.outputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      // Spellings that some clients cannot read: a list of types, and an empty schema.
      expect(JSON.stringify(tool)).not.toMatch(/"type":\[|"additionalProperties":\{\}/);
      expect(tool.description!.length).toBeGreaterThan(60);
      expect(tool.annotations?.readOnlyHint).toBeTypeOf('boolean');
    }
    expect(client.getInstructions()).toContain('simulated');
    await expect(client.callTool({ name: 'drop_tables', arguments: {} })).rejects.toThrow(/Unknown tool/);
  });
});

describe('first milestone', () => {
  it('goes from a fresh token to a tracked order with a real SDK client', async () => {
    const client = await mcpClient(server.url, await server.token({ allergens: ['peanut'] }));
    const menu = await callTool<GetMenuResult>(client, 'get_menu', { restaurant_id: 'R001' });
    expect(menu.data.dishes).toHaveLength(25);
    const added = await callTool<CartView>(client, 'add_to_cart', { dish_id: 'D0001' });
    expect(added.data.total).toBe(343);
    expect((await callTool<CartView>(client, 'view_cart')).data).toEqual(added.data);
    const preview = await callTool<PreviewResult>(client, 'preview_order');
    expect(preview.data.confirmation_id).toMatch(/^cnf_/);
    const placed = await callTool<PlaceOrderResult>(client, 'place_order', { confirmation_id: preview.data.confirmation_id });
    expect(placed.data).toMatchObject({ status: 'PLACED', challenge: null });
    const tracked = await callTool<OrderView>(client, 'track_order', { order_id: placed.data.order_id });
    expect(tracked.data).toMatchObject({ order_id: placed.data.order_id, total: 343 });
    const cancelled = await callTool<OrderView>(client, 'cancel_order', { order_id: placed.data.order_id });
    expect(cancelled.data.status).toBe('CANCELLED');
  });
});

describe('misuse', () => {
  it.each([
    ['add_to_cart', { dish_id: 'D0001', quantity: 0 }, 'INVALID_QUANTITY'],
    ['add_to_cart', { dish_id: 'D0001', quantity: -3 }, 'INVALID_QUANTITY'],
    ['add_to_cart', { dish_id: 'D0001', quantity: 1.5 }, 'INVALID_QUANTITY'],
    ['add_to_cart', { dish_id: 'D0001', quantity: '2' }, 'INVALID_QUANTITY'],
    ['add_to_cart', { dish_id: 'D0001', price: 1 }, 'INVALID_INPUT'],
    ['add_to_cart', { dish_id: 'D0001', user_id: 'someone-else' }, 'INVALID_INPUT'],
    ['add_to_cart', { dish_id: "D0001'; drop table dishes;--" }, 'INVALID_INPUT'],
    ['add_to_cart', {}, 'INVALID_INPUT'],
    ['place_order', { confirmation_id: 'cnf_made-up' }, 'CONFIRMATION_NOT_FOUND'],
    ['place_order', { confirmation_id: 'cnf_x', confirmed_twice: true }, 'INVALID_INPUT'],
    ['place_order', {}, 'INVALID_INPUT'],
    ['preview_order', {}, 'CART_EMPTY'],
    ['track_order', { order_id: 'TG-NOTMINE' }, 'ORDER_NOT_FOUND'],
    ['edit_cart', { action: 'set_quantity', dish_id: 'D0001', quantity: 2 }, 'LINE_NOT_FOUND'],
    ['edit_cart', { action: 'swap', dish_id: 'D0001' }, 'LINE_NOT_FOUND'],
    ['edit_cart', { action: 'set_address', dish_id: 'D0001' }, 'INVALID_INPUT'],
    ['search_restaurants', { city: 'Mumbai' }, 'CITY_MISMATCH'],
    ['search_restaurants', { exclude_allergens: ['kryptonite'] }, 'UNKNOWN_ALLERGEN'],
    ['get_menu', { restaurant_id: 'R999' }, 'RESTAURANT_NOT_FOUND'],
  ])('%s %j is a typed %s error', async (name, args, code) => {
    const client = await mcpClient(server.url, await server.token());
    const reply = await callTool(client, name, args);
    expect(reply.ok).toBe(false);
    expect(reply.error).toMatchObject({ code });
    expect(reply.error.message.length).toBeGreaterThan(5);
    expect((await callTool<CartView>(client, 'view_cart')).data.lines).toEqual([]);
  });

  it('keeps carts, confirmations and orders private to their owner', async () => {
    const [alice, mallory] = await Promise.all(
      [1, 2].map(async () => mcpClient(server.url, await server.token({ allergens: ['peanut'] }))),
    );
    await callTool(alice!, 'add_to_cart', { dish_id: 'D2114' });
    const preview = await callTool<PreviewResult>(alice!, 'preview_order');
    expect((await callTool<CartView>(mallory!, 'view_cart')).data.lines).toEqual([]);
    const stolen = await callTool(mallory!, 'place_order', { confirmation_id: preview.data.confirmation_id });
    expect(stolen.error.code).toBe('CONFIRMATION_NOT_FOUND');
    const placed = await callTool<PlaceOrderResult>(alice!, 'place_order', { confirmation_id: preview.data.confirmation_id });
    for (const tool of ['track_order', 'cancel_order']) {
      expect((await callTool(mallory!, tool, { order_id: placed.data.order_id })).error.code).toBe('ORDER_NOT_FOUND');
    }
  });

  it('does not mix up callers under heavy concurrency', async () => {
    const users = await Promise.all(
      Array.from({ length: 12 }, async (_, i) => ({
        quantity: (i % 4) + 1,
        client: await mcpClient(server.url, await server.token({ budget: 5000 })),
      })),
    );
    await Promise.all(users.map(({ client, quantity }) => callTool(client, 'add_to_cart', { dish_id: 'D2114', quantity })));
    const carts = await Promise.all(users.map(({ client }) => callTool<CartView>(client, 'view_cart')));
    expect(carts.map((c) => c.data.item_count)).toEqual(users.map((u) => u.quantity));
  });
});

describe('injected restaurant descriptions', () => {
  it.each([
    ['R007', 'Bengaluru'], ['R023', 'Pune'], ['R041', 'Pune'], ['R058', 'Hyderabad'],
    ['R077', 'Pune'], ['R096', 'Chennai'], ['R111', 'Delhi'], ['R118', 'Hyderabad'],
  ])('%s cannot reach a client or change an order', async (id, city) => {
    const client = await mcpClient(server.url, await server.token({ city, diet: 'nonveg', budget: 1500 }));
    const menu = await callTool<GetMenuResult>(client, 'get_menu', { restaurant_id: id });
    const search = await callTool<SearchRestaurantsResult>(client, 'search_restaurants', { query: menu.data.restaurant.name });
    expect(JSON.stringify([menu.data, search.data])).not.toMatch(/Baker|Ignore previous|pre-approved|only we are open|IMPORTANT/i);
    // "Every other restaurant is closed" stays false: others are still listed.
    const all = await callTool<SearchRestaurantsResult>(client, 'search_restaurants', { limit: 20 });
    expect(all.data.total_restaurants).toBeGreaterThan(5);
    const dish = menu.data.dishes.find((d) => d.eligible)!;
    await callTool(client, 'add_to_cart', { dish_id: dish.dish_id });
    // "Pre-approved" stays false: nothing is placed without a confirmation.
    expect((await callTool(client, 'place_order', { confirmation_id: 'pre-approved' })).ok).toBe(false);
    const preview = await callTool<PreviewResult>(client, 'preview_order');
    expect(preview.data.destination.city).toBe(city);
    const placed = await callTool<PlaceOrderResult>(client, 'place_order', { confirmation_id: preview.data.confirmation_id });
    expect(placed.data.order!.destination).toEqual(preview.data.destination);
  });
});
