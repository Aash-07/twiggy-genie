/**
 * pnpm smoke [url]     Checks a running deployment from outside, in about ten seconds.
 * It uses only public endpoints and new test users, so it is safe on a live server.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = (process.argv.slice(2).find((arg) => arg !== '--') ?? process.env.BASE_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const at = (path: string) => `${base}${path}`;
type Reply = { ok: boolean; code: string | null; data: Record<string, unknown> };

function expect(condition: unknown, problem: string): asserts condition {
  if (!condition) throw new Error(problem);
}
const json = { 'Content-Type': 'application/json' };
const initialize = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } },
});

async function newUser(profile: Record<string, unknown>) {
  const response = await fetch(at('/api/eval/token'), { method: 'POST', headers: json, body: JSON.stringify(profile) });
  expect(response.ok, `token request returned HTTP ${response.status}`);
  const { token } = (await response.json()) as { token: string };
  const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(at('/mcp')), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
    const result = await client.callTool({ name, arguments: args });
    const data = (result.structuredContent ?? {}) as Reply['data'] & { error?: { code: string } };
    return { ok: !result.isError, code: data.error?.code ?? null, data };
  };
  const get = async (path: string) => (await fetch(at(path), { headers: { Authorization: `Bearer ${token}` } })).json() as Promise<Record<string, unknown>>;
  return { token, client, call, get, close: () => client.close() };
}

const checks: [string, () => Promise<string>][] = [
  ['the server is up and its database is ready', async () => {
    const [health, ready] = await Promise.all([fetch(at('/healthz')), fetch(at('/readyz'))]);
    expect(health.ok && ready.ok, `healthz ${health.status}, readyz ${ready.status}`);
    const { dishes } = (await ready.json()) as { dishes: number };
    expect(dishes === 3000, `${dishes} dishes loaded, expected 3000`);
    return `${dishes} dishes`;
  }],
  ['the web app loads, with a strict content policy', async () => {
    const page = await fetch(at('/'));
    const html = await page.text();
    expect(page.ok && html.includes('<div id="root"'), `HTTP ${page.status}, not the app`);
    const policy = page.headers.get('content-security-policy') ?? '';
    expect(policy.includes("default-src 'self'") && !policy.includes('unsafe-inline'), `content policy: ${policy || 'missing'}`);
    const [script] = /\/assets\/[^"]+\.js/.exec(html) ?? [];
    expect(script && (await fetch(at(script))).ok, 'its script did not load');
    return 'page and script';
  }],
  ['/mcp answers in the protocol, never with the web page', async () => {
    const [none, get] = await Promise.all([
      fetch(at('/mcp'), { method: 'POST', headers: { ...json, Accept: 'application/json, text/event-stream' }, body: initialize }),
      fetch(at('/mcp')),
    ]);
    expect(none.status === 401 && ((await none.json()) as { jsonrpc?: string }).jsonrpc === '2.0', `no token: HTTP ${none.status}`);
    expect(get.status === 405 && !(await get.text()).includes('<html'), `GET: HTTP ${get.status}`);
    return '401 without a token, 405 for GET';
  }],
  ['an SDK client connects and sees the required tools', async () => {
    const user = await newUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const { tools } = await user.client.listTools();
    const required = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
    const missing = required.filter((name) => !tools.some((tool) => tool.name === name));
    expect(!missing.length, `missing: ${missing.join(', ')}`);
    const allergen = await user.call('add_to_cart', { dish_id: 'D2103' });
    expect(allergen.code === 'ALLERGEN_CONFLICT', `a peanut dish returned ${allergen.code ?? 'success'}`);
    await user.close();
    return `${tools.length} tools, peanut dish refused`;
  }],
  ['an order above ₹2,000 takes two approvals and is placed once', async () => {
    const [user, stranger] = await Promise.all([1, 2].map(() => newUser({ diet: 'veg', allergens: [], city: 'Pune', budget: 3000 })));
    await user!.call('add_to_cart', { dish_id: 'D0559', quantity: 21 });
    const first = await user!.call('preview_order');
    expect(first.data.approvals_required === 2, `total ₹${String(first.data.total)} asks for ${String(first.data.approvals_required)} approvals`);
    const one = await user!.call('place_order', { confirmation_id: first.data.confirmation_id });
    expect(one.data.status === 'SECOND_CONFIRMATION_REQUIRED' && one.data.order_id === null, `the first approval returned ${String(one.data.status)}`);
    const second = await user!.call('preview_order', { previous_confirmation_id: first.data.confirmation_id });
    const two = await user!.call('place_order', { confirmation_id: second.data.confirmation_id });
    expect(two.data.status === 'PLACED', `the second approval returned ${two.code ?? String(two.data.status)}`);
    const replay = await user!.call('place_order', { confirmation_id: second.data.confirmation_id });
    expect(replay.code === 'CONFIRMATION_ALREADY_USED', `a replay returned ${replay.code ?? 'success'}`);
    const { orders } = (await user!.get('/api/orders')) as { orders: unknown[] };
    expect(orders.length === 1, `${orders.length} orders exist`);
    const spied = await stranger!.call('track_order', { order_id: two.data.order_id });
    expect(spied.code === 'ORDER_NOT_FOUND', `another user got ${spied.code ?? 'the order'}`);
    await Promise.all([user!.close(), stranger!.close()]);
    return `₹${String(first.data.total)}, one order, hidden from another user`;
  }],
  ['chat streams a real answer and waits for a yes', async () => {
    const user = await newUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const { conversation_id: id, assistant } = (await user.get('/api/chat')) as { conversation_id: string; assistant: { mode: string; model: string | null } };
    const response = await fetch(at(`/api/chat/${id}/turns`), {
      method: 'POST', headers: { ...json, Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ turn_id: crypto.randomUUID(), text: '₹300 ke andar kuch spicy veg, peanuts nahi, 30 min mein' }),
    });
    expect(response.headers.get('content-type')?.includes('text/event-stream'), `content type ${response.headers.get('content-type')}`);
    let chunks = 0;
    let text = '';
    for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
      chunks += 1;
      text += part;
    }
    // One chunk means something between here and the server holds the stream back.
    expect(chunks > 1, 'the reply arrived in one piece, so a proxy is buffering it');
    expect(text.includes('"type":"approval.required"') && text.includes('"type":"turn.completed"'), 'no bill was shown');
    expect(((await user.get('/api/orders')) as { orders: unknown[] }).orders.length === 0, 'it ordered without a yes');
    // Genie still answers when its model does not, so a wrong key would otherwise go unnoticed.
    expect(assistant.mode !== 'model' || !text.includes('"degraded":true'),
      `${assistant.model} is set but did not answer, so basic mode did. Check the key and the server log`);
    await user.close();
    return `${chunks} chunks, ${assistant.mode === 'model' ? `model ${assistant.model}` : 'basic mode, no model'}`;
  }],
];

let failed = 0;
for (const [name, check] of checks) {
  const started = performance.now();
  try {
    const detail = await check();
    console.log(`pass  ${name} (${detail}, ${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${(error as Error).message}`);
  }
}
console.log(`\n${checks.length - failed} of ${checks.length} passed on ${base}`);
process.exitCode = failed ? 1 : 0;
