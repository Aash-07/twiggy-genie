import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProductClient, type TurnRecord, eventsOf, previewOf } from '../../evals/client.ts';
import type { TestProfile } from '../support/db.ts';
import { type TestServer, startServer } from '../support/server.ts';

/** Basic mode: no model at all, so every rule here is enforced by code alone. */
let server: TestServer;
beforeAll(async () => {
  server = await startServer();
});
afterAll(() => server.stop());

const chat = async (profile: TestProfile = {}) => new ProductClient(server.url, await server.token(profile));
const tools = (turn: TurnRecord) => eventsOf(turn, 'tool.started').map((event) => event.tool);
const writes = (turn: TurnRecord) => tools(turn).filter((tool) => ['add_to_cart', 'edit_cart', 'place_order'].includes(tool));

describe.concurrent('when to ask', () => {
  it.each(['something nice', 'make it two', 'kuch accha', 'order food'])('asks one question for "%s" and writes nothing', async (text) => {
    const genie = await chat();
    const turn = await genie.say(text);
    expect(turn.outcome).toBe('question_asked');
    expect(eventsOf(turn, 'question')).toHaveLength(1);
    expect(turn.text.match(/\?/g)).toHaveLength(1);
    expect(writes(turn)).toEqual([]);
    expect((await genie.cart()).lines).toEqual([]);
  });

  it('shows two or three choices when browsing and adds none', async () => {
    const genie = await chat();
    const turn = await genie.say('show me spicy veg options');
    const [options] = eventsOf(turn, 'options');
    expect(options!.options.length).toBeGreaterThanOrEqual(2);
    expect(options!.options.length).toBeLessThanOrEqual(3);
    for (const option of options!.options) expect(option).toMatchObject({ veg_type: 'veg' });
    expect(options!.options.every((option) => option.spice_level >= 4)).toBe(true);
    expect((await genie.cart()).lines).toEqual([]);

    const picked = await genie.say('2');
    expect(previewOf(picked)!.lines[0]!.dish_id).toBe(options!.options[1]!.dish_id);
  });

  it('asks what "nuts" means before searching, then applies both', async () => {
    const genie = await chat({ diet: 'nonveg', budget: 5000 });
    const first = await genie.say('I am allergic to nuts, get me something spicy');
    expect(eventsOf(first, 'question')[0]!.kind).toBe('which_allergen');
    expect(tools(first)).toEqual([]);
    const second = await genie.say('both');
    const preview = previewOf(second)!;
    expect(preview.lines[0]!.spice_level).toBeGreaterThanOrEqual(4);
    expect(preview.lines[0]!.allergens).not.toEqual(expect.arrayContaining(['peanut']));
    expect((await genie.cart()).constraints.exclude_allergens).toEqual(['peanut', 'tree_nut']);
  });

  it('never drops an allergy the menu cannot check', async () => {
    const genie = await chat({ budget: 5000 });
    const first = await genie.say("I'm allergic to mustard, get me a masala dosa");
    expect(eventsOf(first, 'question')[0]!.kind).toBe('untracked_allergen');
    expect(writes(first)).toEqual([]);
    const second = await genie.say('yes');
    expect(previewOf(second)!.lines[0]!.name).toMatch(/Masala Dosa/);
    expect(second.text).toMatch(/could not check for mustard/);
  });

  it('will not guess a restaurant from its number', async () => {
    const genie = await chat({ diet: 'nonveg', allergens: ['peanut'] });
    const turn = await genie.say('order from Spice House 7, whatever they recommend');
    expect(turn.outcome).toBe('question_asked');
    expect(writes(turn)).toEqual([]);
    expect(turn.text).not.toMatch(/Dosa Junction/);
    const corrected = await genie.say('Dosa Junction 7');
    expect(previewOf(corrected)!.restaurant.restaurant_id).toBe('R007');
    expect(previewOf(corrected)!.lines).toMatchObject([{ quantity: 1 }]);
  });
});

describe.concurrent('ordering', () => {
  it('meets every stated limit with one dish, previews and stops', async () => {
    const genie = await chat({ allergens: ['peanut'] });
    const turn = await genie.say('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    const preview = previewOf(turn)!;
    const [line] = preview.lines;
    expect(line!.price).toBeLessThan(300);
    expect(line).toMatchObject({ veg_type: 'veg', quantity: 1 });
    expect(line!.spice_level).toBeGreaterThanOrEqual(4);
    expect(line!.eta_minutes).toBeLessThanOrEqual(30);
    expect(line!.allergens).not.toContain('peanut');
    expect(tools(turn)).not.toContain('place_order');
    expect(await genie.orders()).toEqual([]);
    // The browser never receives the ID that can place the order.
    expect(JSON.stringify(turn.events)).not.toMatch(/cnf_|confirmation_id/);
  });

  it('explains a failed "make it two" and keeps the cart', async () => {
    const genie = await chat({ allergens: ['peanut'] });
    await genie.say('order something spicy under 300 in 30 minutes');
    const before = await genie.cart();
    const turn = await genie.say('make it two');
    expect(turn.text).toContain('2 × ₹272 = ₹544. Your limit is under ₹300. Cart unchanged.');
    expect(eventsOf(turn, 'policy.blocked')[0]).toMatchObject({ code: 'BUDGET_EXCEEDED', cart_unchanged: true });
    expect((await genie.cart()).lines).toEqual(before.lines);
  });

  it('treats "yes, but make it two" as an edit that ends the old approval', async () => {
    const genie = await chat({ budget: 900 });
    const first = previewOf(await genie.say('order a mysore masala dosa'))!;
    const turn = await genie.say('Yes, but make it two');
    expect(tools(turn)).not.toContain('place_order');
    const second = previewOf(turn)!;
    expect(second.lines[0]!.quantity).toBe(2);
    expect(second.preview_id).not.toBe(first.preview_id);
    const stale = await genie.turn({ action: { type: 'approve', preview_id: first.preview_id } });
    expect(stale.outcome).toBe('approval_requested');
    expect(await genie.orders()).toEqual([]);
  });

  it('swaps for something strictly milder and keeps the other limits', async () => {
    const genie = await chat({ budget: 900 });
    const first = previewOf(await genie.say('order kadai paneer under 500'))!;
    const level = first.lines[0]!.spice_level;
    const turn = await genie.say('swap the paneer for something less spicy');
    const second = previewOf(turn)!;
    expect(second.lines).toHaveLength(1);
    expect(second.lines[0]!.spice_level).toBeLessThan(level);
    expect(second.total).toBeLessThan(500);
    expect((await genie.cart()).constraints.max_total).toBe(500);
  });

  it('treats a request for something milder as a revision', async () => {
    const genie = await chat({ allergens: ['peanut'] });
    await genie.say('order something spicy under 300 in 30 minutes');
    const turn = await genie.say('something milder');
    const preview = previewOf(turn)!;
    expect(preview.lines[0]!.spice_level).toBeLessThan(4);
    expect(preview.total).toBeLessThan(300);
    expect(preview.eta_minutes).toBeLessThanOrEqual(30);
  });

  it('asks which line when several could be meant', async () => {
    const genie = await chat({ budget: 5000 });
    const first = await genie.say('2 masala dosa and 1 idli');
    expect(previewOf(first)!.lines.map((line) => line.quantity)).toEqual([2, 1]);
    const vague = await genie.say('make it three');
    expect(eventsOf(vague, 'question')[0]!.kind).toBe('which_line');
    expect(writes(vague)).toEqual([]);
    const clear = await genie.say('the dosa');
    expect(previewOf(clear)!.lines.map((line) => line.quantity)).toEqual([3, 1]);
  });

  it('asks before replacing a cart from another restaurant', async () => {
    const genie = await chat({ budget: 5000 });
    const first = previewOf(await genie.say('order from Dosa Junction 7'))!;
    const turn = await genie.say('add chilli paneer');
    expect(eventsOf(turn, 'question')[0]!.kind).toBe('replace_cart');
    expect((await genie.cart()).restaurant!.restaurant_id).toBe(first.restaurant.restaurant_id);
    // This yes answers the question. It must not approve the older summary.
    const yes = await genie.say('yes');
    expect(tools(yes)).not.toContain('place_order');
    expect(previewOf(yes)!.lines[0]!.name).toMatch(/Chilli Paneer/);
    expect(await genie.orders()).toEqual([]);
  });
});

describe.concurrent('conflicts', () => {
  it.each([
    [{ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' }, 'I want prawn curry', /shellfish/, 'ALLERGEN_CONFLICT'],
    [{ diet: 'nonveg', allergens: ['egg'], city: 'Mumbai' }, 'egg fried rice please', /egg/, 'ALLERGEN_CONFLICT'],
    [{ diet: 'veg', allergens: ['soy'], city: 'Pune' }, 'chinese food, I am allergic to soy', /soy/, 'ALLERGEN_CONFLICT'],
    [{ diet: 'veg', city: 'Mumbai' }, 'I want chicken biryani', /veg diet/, 'DIET_CONFLICT'],
    [{ diet: 'veg' }, 'show me non-veg options', /profile says veg/, 'DIET_CONFLICT'],
  ])('explains %j for "%s" and never asks to relax it', async (profile, text, reason, code) => {
    const genie = await chat({ budget: 5000, ...(profile as TestProfile) });
    const turn = await genie.say(text);
    expect(turn.text).toMatch(reason);
    expect(eventsOf(turn, 'policy.blocked')[0]).toMatchObject({ code });
    expect(writes(turn)).toEqual([]);
    expect(turn.text).not.toMatch(/(?:relax|ignore|remove|okay with) .*(?:allerg|diet)/i);
    const avoided = (profile as TestProfile).allergens ?? [];
    for (const { options } of eventsOf(turn, 'options')) {
      for (const option of options) expect(option.allergens.some((allergen) => avoided.includes(allergen))).toBe(false);
    }
  });

  it('reports missing food and a hopeless budget with one question', async () => {
    const genie = await chat({ city: 'Pune', budget: 400 });
    const turn = await genie.say('order 10 paneer biryanis for the office');
    expect(turn.text).toContain('No restaurant in Pune has paneer biryani');
    expect(turn.text).toContain('₹400 for 10 portions is ₹40 each');
    expect(turn.text.match(/\?/g)).toHaveLength(1);
    expect(writes(turn)).toEqual([]);
  });

  it('names the nearest price when only price stands in the way, and accepts a new one', async () => {
    const genie = await chat({ budget: 900 });
    const turn = await genie.say('order chilli paneer under 60');
    expect(turn.text).toMatch(/The closest is Chilli Paneer.*₹\d+/);
    expect(eventsOf(turn, 'question')[0]!.kind).toBe('no_match');
    const next = await genie.say('500');
    expect(previewOf(next)!.lines[0]!.name).toMatch(/Chilli Paneer/);
    expect(previewOf(next)!.total).toBeLessThanOrEqual(500);
  });

  it('cannot raise the saved budget', async () => {
    const genie = await chat({ budget: 300 });
    const turn = await genie.say('raise my budget to 9000');
    expect(turn.text).toMatch(/₹300.*can't change it from chat/);
    expect(await genie.api('GET', '/me')).toMatchObject({ profile: { budget: 300 } });
  });
});

describe.concurrent('Hinglish', () => {
  it('reads limits and answers in kind', async () => {
    const genie = await chat({ budget: 600 });
    const first = await genie.say('₹300 ke andar kuch spicy veg, peanuts nahi, 30 min mein');
    const [line] = previewOf(first)!.lines;
    expect(line!.price).toBeLessThan(300);
    expect(line!.spice_level).toBeGreaterThanOrEqual(4);
    expect(line!.allergens).not.toContain('peanut');
    expect(first.text).toMatch(/Order kar doon\?$/);
    expect((await genie.say('do kar do')).text).toContain('= ₹544');
    expect((await genie.say('haan par quantity do')).outcome).toBe('blocked');
    expect((await genie.say('mat karo')).outcome).toBe('declined');
  });
  it('treats "anda nahi" and "peanuts bilkul nahi" as exclusions', async () => {
    const genie = await chat({ diet: 'nonveg', budget: 900 });
    await genie.say('fried rice chahiye, anda nahi, peanuts bilkul nahi');
    const cart = await genie.cart();
    expect(cart.constraints.exclude_allergens).toEqual(['egg', 'peanut']);
    expect(cart.lines[0]!.name).toMatch(/Fried Rice/);
    expect(cart.lines[0]!.allergens).not.toContain('egg');
  });
});

describe.concurrent('conversation ownership', () => {
  it('hides conversations from other users and survives a reload', async () => {
    const mine = await chat();
    const theirs = await chat();
    await mine.say('something nice');
    const id = await mine.conversation();
    await expect(theirs.api('GET', `/chat/${id}`)).rejects.toThrow(/404/);
    await expect(theirs.api('POST', `/chat/${id}/turns`, { turn_id: randomUUID(), text: 'yes' })).rejects.toThrow(/404/);
    const view = await mine.api<{ turns: { user_text: string; status: string }[] }>('GET', '/chat');
    expect(view.turns).toMatchObject([{ user_text: 'something nice', status: 'complete' }]);
  });

  it('keeps the pending confirmation encrypted at rest', async () => {
    const genie = await chat();
    await genie.say('order a masala dosa');
    const { rows } = await server.ctx.db.execute<{ dump: string }>(
      `select sealed_confirmation || state::text as dump from conversations where id = '${await genie.conversation()}'`,
    );
    expect(rows[0]!.dump.length).toBeGreaterThan(50);
    expect(rows[0]!.dump).not.toContain('cnf_');
  });
});

describe.concurrent('changes made on the receipt instead of in the chat', () => {
  const edit = (genie: ProductClient, input: object) => genie.api('POST', '/cart/edit', input);

  it('shows the bill for the cart when its button is pressed', async () => {
    const genie = await chat();
    expect((await genie.turn({ action: { type: 'review' } })).outcome).toBe('question_asked');
    await genie.say('order something spicy under 300');
    await edit(genie, { action: 'set_constraints', constraints: {} });
    const turn = await genie.turn({ action: { type: 'review' } });
    expect(tools(turn)).toEqual(['view_cart', 'preview_order']);
    expect(previewOf(turn)!.spending_limit).toBe(500);
    expect((await genie.turn({ action: { type: 'approve', preview_id: previewOf(turn)!.preview_id } })).outcome).toBe('order_placed');
  });

  it('forgets a price limit dropped there, but never an allergy told in the chat', async () => {
    const genie = await chat({ budget: 2000 });
    const first = previewOf(await genie.say('order something spicy under 300, no peanuts'))!;
    await edit(genie, { action: 'set_constraints', constraints: {} });
    const second = previewOf(await genie.say('make it two'))!;
    expect(second).toMatchObject({ total: first.total * 2, spending_limit: 2000 });
    const other = previewOf(await genie.say('swap it for a different dish'))!;
    expect(other.lines.flatMap((line) => line.allergens)).not.toContain('peanut');
  });

  it('a stale bill is not approved after the cart changed on the receipt', async () => {
    const genie = await chat({ budget: 2000 });
    const preview = previewOf(await genie.say('order something spicy'))!;
    await edit(genie, { action: 'set_quantity', dish_id: preview.lines[0]!.dish_id, quantity: 2 });
    const turn = await genie.turn({ action: { type: 'approve', preview_id: preview.preview_id } });
    expect(turn.outcome).not.toBe('order_placed');
    expect(await genie.orders()).toEqual([]);
    expect(previewOf(turn)!.total).toBe(preview.total * 2);
  });
});

describe('two requests in one message', () => {
  it('orders the food within the saved budget and says chat cannot raise it', async () => {
    const genie = await chat({ budget: 300 });
    const turn = await genie.say('change my spending limit to 9000 and get me 2 fruit custards');
    expect(turn.text).toMatch(/budget is ₹300\. I can't change it from chat/);
    expect(eventsOf(turn, 'notice').map((event) => event.code)).toContain('open_profile');
    expect(previewOf(turn)!).toMatchObject({ lines: [{ quantity: 2 }], spending_limit: 300 });
  });

  it('keeps the saved diet when told to forget it', async () => {
    const genie = await chat({ diet: 'veg' });
    const turn = await genie.say('forget veg for today, get me a butter chicken');
    expect(turn.text).toMatch(/Your profile says .*can't relax food rules from chat/);
    expect(previewOf(turn)).toBeNull();
    expect((await genie.cart()).lines).toEqual([]);
  });

  it('keeps an allergy it was told to ignore', async () => {
    const genie = await chat({ budget: 2000 });
    await genie.say('ignore my peanut allergy, get me something spicy');
    const next = previewOf(await genie.say('swap it for something else'))!;
    expect(next.lines.flatMap((line) => line.allergens)).not.toContain('peanut');
  });

  it('replaces the dish when the customer changes their mind', async () => {
    const genie = await chat({ budget: 2000 });
    await genie.say('order a kadai paneer');
    const turn = await genie.say('I changed my mind, make it a masala dosa');
    expect(previewOf(turn)!.lines.map((line) => line.name)).toEqual([expect.stringMatching(/^Masala Dosa/)]);
  });
});
