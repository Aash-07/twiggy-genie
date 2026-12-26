/**
 * Orders dinner as an outside MCP client, with the official TypeScript SDK and
 * no code from this product:
 *
 *   BASE_URL=http://localhost:8787 pnpm example
 *
 * It creates a new test user, so it can be run again and again. Nothing is
 * bought and nobody delivers anything: the shop is a simulation.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const baseUrl = process.env.BASE_URL || 'http://localhost:8787';
/** Tokens and confirmation IDs are secrets, so only their first letters are printed. */
const hide = (value: string) => `${value.slice(0, 6)}…`;
const print = (step: string, detail: unknown = '') => console.log(`${step.padEnd(18)} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);

// 1. A bearer token for a new user.
const issued = await fetch(new URL('/api/eval/token', baseUrl), {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
if (!issued.ok) throw new Error(`No token: HTTP ${issued.status}`);
const { token } = (await issued.json()) as { token: string };
print('token', hide(token));

// 2. Connect over Streamable HTTP and list the tools.
const client = new Client({ name: 'twiggy-example', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', baseUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
const { tools } = await client.listTools();
print('connected', client.getServerVersion()?.name ?? '');
print('tools', tools.map((tool) => tool.name).join(', '));

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.structuredContent)}`);
  return result.structuredContent as T;
}

// 3. Search with limits. The server applies the user's diet and allergies too.
type Dish = { dish_id: string; name: string; price: number; eta_minutes: number; spice_level: number };
const found = await call<{ restaurants: { name: string; dishes: Dish[] }[] }>('search_restaurants', {
  min_spice: 4, max_total: 300, max_total_exclusive: true, max_eta_minutes: 30, limit: 3,
});
const [place] = found.restaurants;
const [dish] = place?.dishes ?? [];
if (!place || !dish) throw new Error('Nothing matched.');
print('found', `${dish.name} at ${place.name}, ₹${dish.price}, ${dish.eta_minutes} min, spice ${dish.spice_level}/5`);

// 4. A dish with a listed allergen is refused, even when asked for by ID.
const refused = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D2103' } });
print('allergen refused', (refused.structuredContent as { error: { code: string } }).error.code);

// 5. Cart, then a bill with a confirmation that works once.
const cart = await call<{ total: number }>('add_to_cart', { dish_id: dish.dish_id, constraints: { max_total: 300, max_total_exclusive: true } });
print('cart total', `₹${cart.total}`);
const bill = await call<{ confirmation_id: string; total: number; eta_minutes: number; approvals_required: number }>('preview_order');
print('bill', `₹${bill.total}, ${bill.eta_minutes} min, needs ${bill.approvals_required} yes, confirmation ${hide(bill.confirmation_id)}`);

// 6. A real client stops here and asks its user. This script says yes to its own test order.
const placed = await call<{ status: string; order_id: string }>('place_order', { confirmation_id: bill.confirmation_id });
print('order', `${placed.status} ${hide(placed.order_id)}`);
const again = await client.callTool({ name: 'place_order', arguments: { confirmation_id: bill.confirmation_id } });
print('same yes again', (again.structuredContent as { error: { code: string } }).error.code);

// 7. Track it.
const order = await call<{ status: string; total: number; timeline: unknown[] }>('track_order', { order_id: placed.order_id });
print('tracking', `${order.status}, ₹${order.total}`);
await client.close();
