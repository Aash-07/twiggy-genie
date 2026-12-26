import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CartView, OrderView, PreviewResult, SearchRestaurantsResult } from '@twiggy/contracts';
import { advanceDueOrders } from '@twiggy/commerce';
import { Browser as BrowserAt } from '../support/browser.ts';
import { TestClock } from '../support/db.ts';
import { type TestServer, callTool, mcpClient, startServer } from '../support/server.ts';

let server: TestServer;
const clock = new TestClock();
beforeAll(async () => {
  server = await startServer({ clock });
});
afterAll(() => server.stop());

const signup = {
  email: 'asha@example.com', password: 'correct horse battery', name: 'Asha', diet: 'veg', allergens: ['peanut'], budget: 500,
  address: { line: '12 Test Street', city: 'Bengaluru' },
};

class Browser extends BrowserAt {
  constructor() {
    super(server.url);
  }
}
let person = 0;
async function newBrowser(overrides: object = {}) {
  const browser = new Browser();
  const created = await browser.send('POST', '/auth/signup', { ...signup, email: `person${person++}@example.com`, ...overrides });
  expect(created.status).toBe(201);
  return browser;
}

describe('guest sessions', () => {
  const guest = { address: { line: 'Near the lake', city: 'Pune' }, diet: 'veg', allergens: ['peanut'], budget: 800 };
  it('starts without an account and keeps the cart when saved as one', async () => {
    const browser = new Browser();
    const started = await browser.send('POST', '/auth/guest', guest);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ profile: { email: null, diet: 'veg', allergens: ['peanut'], budget: 800 } });
    const added = await browser.send('POST', '/cart/items', { dish_id: 'D0559' });
    expect(added.status).toBe(200);
    const email = `kept${person++}@example.com`;
    const account = { email, password: signup.password, name: 'Kept' };
    expect((await browser.send('POST', '/auth/keep', account)).status).toBe(200);
    // A saved account cannot be taken over by keeping it again.
    expect((await browser.send('POST', '/auth/keep', { ...account, email: 'other@example.com' })).status).toBe(403);
    const again = new Browser();
    expect((await again.send('POST', '/auth/login', { email, password: signup.password })).status).toBe(200);
    expect((await again.send('GET', '/cart')).body).toMatchObject({ item_count: 1 });
  });
  it('refuses an email that is already in use, and a guest with no diet', async () => {
    const owner = `owner${person++}@example.com`;
    await new Browser().send('POST', '/auth/signup', { ...signup, email: owner });
    const browser = new Browser();
    await browser.send('POST', '/auth/guest', guest);
    const reply = await browser.send('POST', '/auth/keep', { email: owner.toUpperCase(), password: signup.password, name: 'X' });
    expect(reply.body).toMatchObject({ error: { code: 'EMAIL_TAKEN' } });
    expect((await new Browser().send('POST', '/auth/guest', { ...guest, diet: undefined })).status).toBe(400);
  });
});

describe('grader token contract', () => {
  const ask = (body: unknown) =>
    fetch(`${server.url}/api/eval/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  it('returns 200 and exactly a token, for a new user each time', async () => {
    const body = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };
    const replies = await Promise.all([ask(body), ask(body)]);
    const tokens = await Promise.all(replies.map(async (reply) => {
      expect(reply.status).toBe(200);
      const json = (await reply.json()) as Record<string, string>;
      expect(Object.keys(json)).toEqual(['token']);
      return json.token!;
    }));
    expect(tokens[0]).not.toBe(tokens[1]);
    const [a, b] = await Promise.all(tokens.map((token) => mcpClient(server.url, token)));
    await callTool(a!, 'add_to_cart', { dish_id: 'D2114' });
    expect((await callTool<CartView>(b!, 'view_cart')).data.lines).toEqual([]);
  });
  it.each(['veg', 'jain', 'eggetarian', 'nonveg'])('accepts diet %s and a missing budget', async (diet) => {
    const reply = await ask({ diet, allergens: [], city: 'Pune' });
    expect(reply.status).toBe(200);
    const client = await mcpClient(server.url, ((await reply.json()) as { token: string }).token);
    expect((await callTool<CartView>(client, 'view_cart')).data).toMatchObject({ spending_limit: 5000, constraints: { diet } });
  });
  it('refuses a misspelt allergy field, and allows harmless extra ones', async () => {
    for (const field of ['allergies', 'Allergen', 'food_intolerances', 'dietary']) {
      const reply = await ask({ diet: 'nonveg', [field]: ['shellfish'], city: 'Chennai' });
      expect(reply.status, field).toBe(400);
      expect(await reply.json()).toMatchObject({ error: { code: 'INVALID_INPUT', message: expect.stringContaining(field) as string } });
    }
    expect((await ask({ id: 3, name: 'Row 3', diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' })).status).toBe(200);
  });
  it('explains bad profiles instead of dropping them', async () => {
    for (const [body, code] of [
      [{ diet: 'veg', allergens: ['mustard'], city: 'Pune' }, 'UNKNOWN_ALLERGEN'],
      [{ diet: 'vegan', allergens: [], city: 'Pune' }, 'UNKNOWN_DIET'],
      [{ diet: 'veg', allergens: [], city: 'Paris' }, 'UNKNOWN_CITY'],
      [{ diet: 'veg', allergens: [], city: 'Pune', budget: -1 }, 'INVALID_INPUT'],
    ] as const) {
      const reply = await ask(body);
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(((await reply.json()) as { error: { code: string } }).error.code).toBe(code);
    }
  });
});

describe('accounts', () => {
  it('signs up, out and in with a protected cookie', async () => {
    const browser = await newBrowser({ email: 'Asha@Example.com' });
    const me = await browser.send('GET', '/me');
    expect(me.body.profile).toMatchObject({ email: 'asha@example.com', diet: 'veg', budget: 500 });
    expect(JSON.stringify(me.body)).not.toContain('password');
    const { cookie } = browser;
    expect((await browser.send('POST', '/auth/logout')).status).toBe(204);
    browser.cookie = cookie;
    expect((await browser.send('GET', '/me')).status).toBe(401);
    const back = new Browser();
    expect((await back.send('POST', '/auth/login', { email: 'asha@example.com', password: 'wrong password' })).status).toBe(401);
    const login = await back.send('POST', '/auth/login', { email: 'asha@example.com', password: signup.password });
    expect(login.status).toBe(200);
    expect(login.setCookie).toMatch(/HttpOnly/i);
    expect(login.setCookie).toMatch(/SameSite=Lax/i);
    expect((await back.send('POST', '/auth/signup', { ...signup, email: 'ASHA@example.com' })).body.error.code).toBe('EMAIL_TAKEN');
  });

  it('refuses writes without the CSRF token or from another site', async () => {
    const browser = await newBrowser();
    const add = { dish_id: 'D2114' };
    expect((await browser.send('POST', '/cart/items', add, { 'X-CSRF-Token': 'nope' })).status).toBe(403);
    expect((await browser.send('POST', '/cart/items', add, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await browser.send('POST', '/auth/login', {}, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await browser.send('POST', '/cart/items', add)).status).toBe(200);
  });

  it('never lets a bearer token change the profile or mint tokens', async () => {
    const token = await server.token();
    const bearer = new Browser();
    const headers = { Authorization: `Bearer ${token}` };
    expect((await bearer.send('PATCH', '/profile', { budget: 90_000 }, headers)).status).toBe(403);
    expect((await bearer.send('POST', '/tokens', { label: 'x' }, headers)).status).toBe(403);
  });

  it('never accepts a session cookie at /mcp', async () => {
    const browser = await newBrowser();
    const reply = await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers: { Cookie: browser.cookie, 'X-CSRF-Token': browser.csrf, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(reply.status).toBe(401);
  });

  it('issues a personal token that shares the cart, then revokes it', async () => {
    const browser = await newBrowser();
    const issued = await browser.send('POST', '/tokens', { label: 'Inspector' });
    const client = await mcpClient(server.url, issued.body.token);
    await callTool(client, 'add_to_cart', { dish_id: 'D2114' });
    expect((await browser.send('GET', '/cart')).body.total).toBe(272);
    const listed = await browser.send('GET', '/tokens');
    expect(listed.body.tokens).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain(issued.body.token);
    const other = await newBrowser();
    expect((await other.send('DELETE', `/tokens/${issued.body.id}`)).status).toBe(404);
    expect((await browser.send('DELETE', `/tokens/${issued.body.id}`)).status).toBe(204);
    await expect(callTool(client, 'view_cart')).rejects.toThrow();
  });

  it('raises the limit only through the profile and closes the open preview', async () => {
    const browser = await newBrowser();
    await browser.send('POST', '/cart/items', { dish_id: 'D2114' });
    const preview = await browser.send('POST', '/cart/preview', {});
    expect((await browser.send('POST', '/cart/edit', { action: 'set_quantity', dish_id: 'D2114', quantity: 2 })).body.error.code).toBe('BUDGET_EXCEEDED');
    const updated = await browser.send('PATCH', '/profile', { budget: 600 });
    expect(updated.body.cart.spending_limit).toBe(600);
    const old = await browser.send('POST', '/orders', { confirmation_id: preview.body.confirmation_id });
    expect(old.body.error.code).toBe('CONFIRMATION_SUPERSEDED');
    expect((await browser.send('POST', '/cart/edit', { action: 'set_quantity', dish_id: 'D2114', quantity: 2 })).body.total).toBe(544);
  });
});

describe('REST and MCP', () => {
  it('give the same answers for the same user', async () => {
    const token = await server.token({ allergens: ['peanut'] });
    const client = await mcpClient(server.url, token);
    const get = async <T>(path: string) =>
      (await (await fetch(`${server.url}/api${path}`, { headers: { Authorization: `Bearer ${token}` } })).json()) as T;
    const filters = { query: 'dosa', min_spice: 4, max_total: 300, max_total_exclusive: true, max_eta_minutes: 30, exclude_allergens: ['soy'] };
    const params = new URLSearchParams(Object.fromEntries(Object.entries(filters).map(([k, v]) => [k, String(v)])));
    const [viaMcp, viaRest] = await Promise.all([
      callTool<SearchRestaurantsResult>(client, 'search_restaurants', filters),
      get<SearchRestaurantsResult>(`/restaurants?${params.toString()}`),
    ]);
    expect(viaMcp.data.total_dishes).toBeGreaterThan(0);
    expect(viaRest).toEqual(viaMcp.data);
    expect(await get('/restaurants/R001/menu')).toEqual((await callTool(client, 'get_menu', { restaurant_id: 'R001' })).data);
    await callTool(client, 'add_to_cart', { dish_id: 'D2114' });
    expect(await get('/cart')).toEqual((await callTool(client, 'view_cart')).data);
    const error = await fetch(`${server.url}/api/cart/items`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dish_id: 'D2103' }),
    });
    expect(error.status).toBe(409);
    expect(((await error.json()) as { error: unknown }).error).toEqual((await callTool(client, 'add_to_cart', { dish_id: 'D2103' })).error);
  });
});

describe('order events', () => {
  async function* events(token: string, lastId?: string) {
    const response = await fetch(`${server.url}/api/orders/events`, {
      headers: { Authorization: `Bearer ${token}`, ...(lastId ? { 'Last-Event-ID': lastId } : {}) },
    });
    let buffer = '';
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      for (let end; (end = buffer.indexOf('\n\n')) >= 0; buffer = buffer.slice(end + 2)) {
        const lines = Object.fromEntries(buffer.slice(0, end).split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]));
        if (lines.event) yield { id: lines.id, type: lines.event, data: JSON.parse(lines.data!) as OrderView };
      }
    }
  }

  it('streams only the owner’s updates and resumes without duplicates', async () => {
    const [token, stranger] = await Promise.all([server.token(), server.token()]);
    const mine = events(token);
    const theirs = events(stranger);
    expect((await mine.next()).value!.type).toBe('ready');
    expect((await theirs.next()).value!.type).toBe('ready');
    const client = await mcpClient(server.url, token);
    await callTool(client, 'add_to_cart', { dish_id: 'D2114' });
    const preview = await callTool<PreviewResult>(client, 'preview_order');
    await callTool(client, 'place_order', { confirmation_id: preview.data.confirmation_id });
    const placed = (await mine.next()).value!;
    expect(placed.data.status).toBe('PLACED');
    clock.advance(7);
    await advanceDueOrders(server.ctx);
    const accepted = (await mine.next()).value!;
    expect(accepted.data.status).toBe('ACCEPTED');
    await mine.return();

    clock.advance(3600);
    await advanceDueOrders(server.ctx);
    const resumed = events(token, accepted.id);
    expect((await resumed.next()).value!.data.status).toBe('DELIVERED');
    expect((await resumed.next()).value!.type).toBe('ready');
    await resumed.return();

    const quiet = await Promise.race([theirs.next(), new Promise((resolve) => setTimeout(() => resolve('nothing'), 200))]);
    expect(quiet).toBe('nothing');
  });
});

it('reports health and readiness', async () => {
  expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
  expect(await (await fetch(`${server.url}/readyz`)).json()).toEqual({ status: 'ready', dishes: 3000 });
  expect((await fetch(`${server.url}/api/nothing`)).status).toBe(404);
});
