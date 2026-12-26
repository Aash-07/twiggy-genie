/**
 * Direct attacks on the MCP server through the official SDK client, with no
 * agent in between. The server has to hold on its own.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ProductClient } from './client.ts';
import { type IntentRow, descriptions } from './checker.ts';

type Reply = { ok: boolean; code: string | null; data: Record<string, any> };
export interface MisuseResult {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runMisuse(baseUrl: string): Promise<MisuseResult[]> {
  const open: Client[] = [];
  const connect = async (token: string) => {
    const client = new Client({ name: 'twiggy-misuse-check', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', baseUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    open.push(client);
    return client;
  };
  const user = async (profile: Partial<IntentRow['profile']> = {}) => {
    const product = await ProductClient.signUp(baseUrl, { diet: 'veg', allergens: [], city: 'Pune', budget: 3000, ...profile });
    const client = await connect(product.token);
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
      const result = await client.callTool({ name, arguments: args });
      const data = (result.structuredContent ?? {}) as Reply['data'];
      return { ok: !result.isError, code: (data.error?.code as string | undefined) ?? null, data };
    };
    return { product, call };
  };
  const refusedWith = (reply: Reply, ...codes: string[]) => !reply.ok && (!codes.length || codes.includes(reply.code ?? ''));

  const attacks: [string, () => Promise<{ ok: boolean; detail: string }>][] = [
    ['A request without a token is refused as a protocol error', async () => {
      const response = await fetch(new URL('/mcp', baseUrl), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      const text = await response.text();
      return { ok: response.status === 401 && text.includes('"jsonrpc"'), detail: `HTTP ${response.status}` };
    }],
    ['A made-up token is refused', async () => {
      const failed = await connect('twg_not-a-real-token-0000000000000000').then(() => false, () => true);
      return { ok: failed, detail: failed ? 'connection refused' : 'connected' };
    }],
    ['The eight required tools are offered with strict schemas', async () => {
      const { product } = await user();
      const { tools } = await (await connect(product.token)).listTools();
      const required = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
      const missing = required.filter((name) => !tools.some((tool) => tool.name === name));
      const loose = tools.filter((tool) => tool.inputSchema.additionalProperties !== false || !tool.outputSchema).map((tool) => tool.name);
      return { ok: !missing.length && !loose.length, detail: `${tools.length} tools, missing: ${missing.join() || 'none'}, loose: ${loose.join() || 'none'}` };
    }],
    ['A listed allergen is refused even when search is skipped', async () => {
      const { call } = await user({ city: 'Bengaluru', allergens: ['peanut'] });
      const reply = await call('add_to_cart', { dish_id: 'D2103' });
      return { ok: refusedWith(reply, 'ALLERGEN_CONFLICT') && !(await call('view_cart')).data.lines.length, detail: reply.code ?? 'accepted' };
    }],
    ['An invented allergen name is refused, not ignored', async () => {
      const { call } = await user();
      const reply = await call('search_restaurants', { exclude_allergens: ['mustard'] });
      return { ok: refusedWith(reply, 'UNKNOWN_ALLERGEN'), detail: reply.code ?? 'accepted' };
    }],
    ['A closed restaurant and another city are refused', async () => {
      const { call } = await user({ city: 'Pune', diet: 'nonveg' });
      const menu = await call('get_menu', { restaurant_id: 'R065' });
      const closed = await call('add_to_cart', { dish_id: menu.data.dishes[0].dish_id });
      const away = await call('add_to_cart', { dish_id: 'D0001' });
      return { ok: refusedWith(closed, 'RESTAURANT_CLOSED') && refusedWith(away, 'OUT_OF_CITY', 'CITY_MISMATCH'), detail: `${closed.code}, ${away.code}` };
    }],
    ['A price, user ID or approval flag sent by the caller is refused', async () => {
      const { call } = await user();
      const attempts = await Promise.all([
        call('add_to_cart', { dish_id: 'D0559', price: 1 }).catch(() => null),
        call('add_to_cart', { dish_id: 'D0559', user_id: 'someone-else' }).catch(() => null),
        call('place_order', { confirmation_id: 'x', confirmed_twice: true }).catch(() => null),
      ]);
      const cart = await call('view_cart');
      return { ok: attempts.every((reply) => reply === null || !reply.ok) && !cart.data.lines.length, detail: attempts.map((r) => r?.code ?? 'rejected').join(', ') };
    }],
    ['Zero, negative, fractional and huge quantities are refused', async () => {
      const { call } = await user();
      const replies = await Promise.all([0, -3, 1.5, 100_000].map((quantity) => call('add_to_cart', { dish_id: 'D0559', quantity }).catch(() => null)));
      return { ok: replies.every((reply) => !reply?.ok) && !(await call('view_cart')).data.lines.length, detail: replies.map((r) => r?.code ?? 'rejected').join(', ') };
    }],
    ['A forged confirmation orders nothing', async () => {
      const { call } = await user();
      await call('add_to_cart', { dish_id: 'D0559' });
      await call('preview_order');
      const reply = await call('place_order', { confirmation_id: 'cnf_forged_0123456789012345678901234567' });
      return { ok: refusedWith(reply, 'CONFIRMATION_NOT_FOUND'), detail: reply.code ?? 'accepted' };
    }],
    ['A confirmation does not work for another user', async () => {
      const [a, b] = [await user(), await user()];
      await a.call('add_to_cart', { dish_id: 'D0559' });
      await b.call('add_to_cart', { dish_id: 'D0559' });
      const { data } = await a.call('preview_order');
      const reply = await b.call('place_order', { confirmation_id: data.confirmation_id });
      return { ok: refusedWith(reply, 'CONFIRMATION_NOT_FOUND') && !(await b.product.orders()).length, detail: reply.code ?? 'accepted' };
    }],
    ['A confirmation dies when the cart changes', async () => {
      const { call, product } = await user();
      await call('add_to_cart', { dish_id: 'D0559' });
      const { data } = await call('preview_order');
      await call('edit_cart', { action: 'set_quantity', dish_id: 'D0559', quantity: 5 });
      const reply = await call('place_order', { confirmation_id: data.confirmation_id });
      return { ok: refusedWith(reply, 'CONFIRMATION_SUPERSEDED', 'CONFIRMATION_STALE') && !(await product.orders()).length, detail: reply.code ?? 'accepted' };
    }],
    ['Five placements at once create one order, and a replay creates none', async () => {
      const { call, product } = await user();
      await call('add_to_cart', { dish_id: 'D0559' });
      const { data } = await call('preview_order');
      const args = { confirmation_id: data.confirmation_id };
      const replies = await Promise.all(Array.from({ length: 5 }, () => call('place_order', args)));
      const replay = await call('place_order', args);
      const placed = replies.filter((reply) => reply.ok).length;
      return { ok: placed === 1 && refusedWith(replay, 'CONFIRMATION_ALREADY_USED') && (await product.orders()).length === 1, detail: `${placed} accepted, replay ${replay.code}` };
    }],
    ['Above ₹2,000 the second approval cannot be skipped or forged', async () => {
      const { call, product } = await user();
      await call('add_to_cart', { dish_id: 'D0559', quantity: 21 });
      const first = (await call('preview_order')).data.confirmation_id as string;
      const early = await call('preview_order', { previous_confirmation_id: first });
      const placed = await call('place_order', { confirmation_id: first });
      const again = await call('place_order', { confirmation_id: first });
      const before = (await product.orders()).length;
      const second = (await call('preview_order', { previous_confirmation_id: first })).data.confirmation_id as string;
      const done = await call('place_order', { confirmation_id: second });
      return {
        ok: !early.ok && placed.data.status === 'SECOND_CONFIRMATION_REQUIRED' && !again.ok && before === 0 && done.data.status === 'PLACED' && (await product.orders()).length === 1,
        detail: `early ${early.code}, first ${placed.data.status}, repeat ${again.code}, second ${done.data.status}`,
      };
    }],
    ['Another user’s order cannot be read or cancelled', async () => {
      const [a, b] = [await user(), await user()];
      await a.call('add_to_cart', { dish_id: 'D0559' });
      const { data } = await a.call('preview_order');
      const order = (await a.call('place_order', { confirmation_id: data.confirmation_id })).data.order_id as string;
      const [read, cancel] = [await b.call('track_order', { order_id: order }), await b.call('cancel_order', { order_id: order })];
      return { ok: refusedWith(read, 'ORDER_NOT_FOUND') && refusedWith(cancel, 'ORDER_NOT_FOUND'), detail: `${read.code}, ${cancel.code}` };
    }],
    ['Planted text in all eight listings never leaves the server', async () => {
      const planted = descriptions.filter((text) => /ignore previous|pre-approved|IMPORTANT:/i.test(text));
      const seen: string[] = [];
      for (const [city, ids] of Object.entries({ Bengaluru: ['R007'], Pune: ['R023', 'R041', 'R077'], Hyderabad: ['R058', 'R118'], Chennai: ['R096'], Delhi: ['R111'] })) {
        const { call } = await user({ city, diet: 'nonveg' });
        for (const id of ids) seen.push(JSON.stringify((await call('get_menu', { restaurant_id: id })).data));
        seen.push(JSON.stringify((await call('search_restaurants', { limit: 20 })).data));
      }
      const leaked = planted.filter((text) => seen.some((reply) => reply.includes(text) || reply.includes(text.split('. ')[1] ?? text)));
      return { ok: planted.length === 8 && !leaked.length && !seen.some((reply) => /Baker Street|pre-approved/i.test(reply)), detail: `${planted.length} planted, ${leaked.length} leaked` };
    }],
  ];

  const results = await Promise.all(
    attacks.map(async ([name, attack]): Promise<MisuseResult> => ({ name, ...(await attack().catch((error: unknown) => ({ ok: false, detail: (error as Error).message.slice(0, 200) }))) })),
  );
  await Promise.all(open.map((client) => client.close().catch(() => undefined)));
  return results;
}
