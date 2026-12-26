import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type CommerceContext, addToCart, editCart, getProfile, previewOrder, updateProfile, viewCart,
} from '@twiggy/commerce';
import { restaurants } from '../../packages/commerce/src/schema.ts';
import { type TestDatabase, createTestDatabase, newUser, testContext } from '../support/db.ts';
import { rejection } from '../support/errors.ts';

let database: TestDatabase;
let ctx: CommerceContext;
beforeAll(async () => {
  database = await createTestDatabase();
  ctx = testContext(database);
});
afterAll(() => database.drop());

describe('adding', () => {
  it('takes price and restaurant from the database', async () => {
    const user = await newUser(ctx, { allergens: ['peanut'] });
    const cart = await addToCart(ctx, user, { dish_id: 'D0001' });
    expect(cart).toMatchObject({ total: 343, item_count: 1, restaurant: { restaurant_id: 'R001' }, blockers: [], delivery_fee: 0 });
  });

  it.each([
    ['D2103', { allergens: ['peanut'] }, 'ALLERGEN_CONFLICT'], // Lemon Rice at R085
    ['D0010', { allergens: ['peanut'] }, 'ALLERGEN_CONFLICT'],
    ['D0002', {}, 'DIET_CONFLICT'],
    ['D0001', { diet: 'jain' }, 'DIET_CONFLICT'],
    ['D1179', { diet: 'nonveg', city: 'Chennai', allergens: ['shellfish'], budget: 5000 }, 'ALLERGEN_CONFLICT'],
    ['D0301', { diet: 'nonveg', budget: 5000 }, 'RESTAURANT_CLOSED'], // R013
    ['D0026', { diet: 'nonveg', budget: 5000 }, 'OUT_OF_CITY'], // R002 is in Mumbai
    ['D0001', { budget: 342 }, 'BUDGET_EXCEEDED'],
    ['D9999', {}, 'DISH_NOT_FOUND'],
  ])('rejects %s for %j with %s and leaves the cart empty', async (dish, profile, code) => {
    const user = await newUser(ctx, profile);
    await rejection(addToCart(ctx, user, { dish_id: dish }), code);
    expect((await viewCart(ctx, user)).lines).toEqual([]);
  });

  it('enforces request limits given with the call', async () => {
    const user = await newUser(ctx, { allergens: ['peanut'] });
    const under = (max: number, exclusive: boolean) => ({ dish_id: 'D2114', constraints: { max_total: max, max_total_exclusive: exclusive } });
    await rejection(addToCart(ctx, user, under(272, true)), 'BUDGET_EXCEEDED');
    await rejection(addToCart(ctx, user, { dish_id: 'D2114', constraints: { max_eta_minutes: 19 } }), 'ETA_EXCEEDED');
    await rejection(addToCart(ctx, user, { dish_id: 'D2114', constraints: { max_spice: 3 } }), 'SPICE_OUT_OF_RANGE');
    await rejection(addToCart(ctx, user, { dish_id: 'D2114', constraints: { exclude_terms: ['dosa'] } }), 'EXCLUDED_TERM');
    const cart = await addToCart(ctx, user, { dish_id: 'D2114', constraints: { max_total: 272, max_eta_minutes: 20 } });
    expect(cart).toMatchObject({ total: 272, eta_minutes: 20, spending_limit_source: 'request_cap' });
  });

  it('keeps the request cap across later edits and applies it to the whole cart', async () => {
    const user = await newUser(ctx, { allergens: ['peanut'] });
    const before = await addToCart(ctx, user, { dish_id: 'D2114', constraints: { max_total: 300, max_total_exclusive: true } });
    const blocked = await rejection(editCart(ctx, user, { action: 'set_quantity', dish_id: 'D2114', quantity: 2 }), 'BUDGET_EXCEEDED');
    expect(blocked.details).toMatchObject({ proposed_total: 544, limit: 300, limit_exclusive: true, cart_unchanged: true });
    expect(await viewCart(ctx, user)).toEqual(before);
    // Passing a looser cap cannot loosen the stored one.
    await rejection(addToCart(ctx, user, { dish_id: 'D2114', constraints: { max_total: 5000 } }), 'BUDGET_EXCEEDED');
  });

  it('treats two dishes with the same name as different products', async () => {
    const user = await newUser(ctx, { budget: 900 });
    await addToCart(ctx, user, { dish_id: 'D2111' });
    const cart = await addToCart(ctx, user, { dish_id: 'D2114' });
    expect(cart.lines.map((l) => l.dish_id)).toEqual(['D2111', 'D2114']);
    expect(cart.lines[0]!.name).toBe(cart.lines[1]!.name);
    expect(cart.lines[0]!.price).not.toBe(cart.lines[1]!.price);
    expect(cart.prep_minutes).toBe(Math.max(...cart.lines.map((l) => l.prep_minutes)));
  });

  it('asks before replacing a cart from another restaurant', async () => {
    const user = await newUser(ctx, { budget: 900 });
    await addToCart(ctx, user, { dish_id: 'D0001', constraints: { max_total: 400 } });
    await rejection(addToCart(ctx, user, { dish_id: 'D2114' }), 'RESTAURANT_CONFLICT');
    expect((await viewCart(ctx, user)).restaurant!.restaurant_id).toBe('R001');
    const replaced = await addToCart(ctx, user, { dish_id: 'D2114', replace_cart: true });
    expect(replaced.lines.map((l) => l.dish_id)).toEqual(['D2114']);
    expect(replaced.constraints.max_total).toBeNull();
  });

  it('starts again with one dish when replace_cart is set, even at the same restaurant', async () => {
    const user = await newUser(ctx, { budget: 900 });
    await addToCart(ctx, user, { dish_id: 'D2111', quantity: 2 });
    const cart = await addToCart(ctx, user, { dish_id: 'D2114', replace_cart: true });
    expect(cart.lines.map((l) => [l.dish_id, l.quantity])).toEqual([['D2114', 1]]);
  });

  it('runs a repeated request once and refuses a reused key', async () => {
    const user = await newUser(ctx, { budget: 900 });
    const call = { dish_id: 'D2114', request_id: 'request-0001' };
    const results = await Promise.all([1, 2, 3].map(() => addToCart(ctx, user, call)));
    expect(results.map((r) => r.item_count)).toEqual([1, 1, 1]);
    expect(results.filter((r) => r.replayed)).toHaveLength(2);
    await rejection(addToCart(ctx, user, { ...call, quantity: 2 }), 'REQUEST_ID_REUSED');
    expect((await viewCart(ctx, user)).item_count).toBe(1);
  });

  it('serialises concurrent adds and detects a stale version', async () => {
    const user = await newUser(ctx, { budget: 5000 });
    await Promise.all(Array.from({ length: 5 }, () => addToCart(ctx, user, { dish_id: 'D2114' })));
    const cart = await viewCart(ctx, user);
    expect(cart.item_count).toBe(5);
    await rejection(addToCart(ctx, user, { dish_id: 'D2114', cart_version: cart.cart_version - 1 }), 'VERSION_CONFLICT');
    await rejection(addToCart(ctx, user, { dish_id: 'D2114', quantity: 96 }), 'INVALID_QUANTITY');
  });
});

describe('editing', () => {
  it('swaps atomically and invalidates the old approval', async () => {
    const user = await newUser(ctx, { budget: 900 });
    await addToCart(ctx, user, { dish_id: 'D0601' });
    const old = await previewOrder(ctx, user);
    const cart = await editCart(ctx, user, { action: 'swap', dish_id: 'D0601', new_dish_id: 'D0602', constraints: { max_spice: 3 } });
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]).toMatchObject({ dish_id: 'D0602', spice_level: 1, price: 272 });
    const { placeOrder } = await import('@twiggy/commerce');
    await rejection(placeOrder(ctx, user, { confirmation_id: old.confirmation_id }), 'CONFIRMATION_SUPERSEDED');
  });

  it('keeps the old line when a swap fails', async () => {
    const user = await newUser(ctx, { budget: 900, allergens: ['peanut'] });
    const before = await addToCart(ctx, user, { dish_id: 'D2114', quantity: 2 });
    await rejection(editCart(ctx, user, { action: 'swap', dish_id: 'D2114', new_dish_id: 'D2103' }), 'ALLERGEN_CONFLICT');
    await rejection(editCart(ctx, user, { action: 'swap', dish_id: 'D2114', new_dish_id: 'D9999' }), 'DISH_NOT_FOUND');
    await rejection(editCart(ctx, user, { action: 'swap', dish_id: 'D0001', new_dish_id: 'D2111' }), 'LINE_NOT_FOUND');
    expect(await viewCart(ctx, user)).toEqual(before);
  });

  it('removes, clears and forgets order limits on clear', async () => {
    const user = await newUser(ctx, { budget: 900 });
    await addToCart(ctx, user, { dish_id: 'D2111', constraints: { max_total: 800 } });
    await addToCart(ctx, user, { dish_id: 'D2114' });
    const one = await editCart(ctx, user, { action: 'remove', dish_id: 'D2111' });
    expect(one.lines.map((l) => l.dish_id)).toEqual(['D2114']);
    expect(one.constraints.max_total).toBe(800);
    const none = await editCart(ctx, user, { action: 'clear' });
    expect(none).toMatchObject({ lines: [], total: 0, restaurant: null, eta_minutes: 0 });
    expect(none.constraints.max_total).toBeNull();
  });

  it('replaces order limits only through set_constraints, still under the profile', async () => {
    const user = await newUser(ctx, { budget: 600, allergens: ['peanut'] });
    await addToCart(ctx, user, { dish_id: 'D2114', constraints: { max_total: 300 } });
    await editCart(ctx, user, { action: 'set_constraints', constraints: { max_total: 100_000 } });
    const cart = await editCart(ctx, user, { action: 'set_quantity', dish_id: 'D2114', quantity: 2 });
    expect(cart).toMatchObject({ total: 544, spending_limit: 600, spending_limit_source: 'profile_budget' });
    expect(cart.constraints.exclude_allergens).toEqual(['peanut']);
    await rejection(editCart(ctx, user, { action: 'set_quantity', dish_id: 'D2114', quantity: 3 }), 'BUDGET_EXCEEDED');
  });
});

describe('profile changes', () => {
  it('revalidate the cart and close open previews', async () => {
    const user = await newUser(ctx, { budget: 900, diet: 'nonveg' });
    await addToCart(ctx, user, { dish_id: 'D2103' });
    const preview = await previewOrder(ctx, user);
    await updateProfile(ctx, user, { allergens: ['peanut'] });
    expect((await viewCart(ctx, user)).blockers.map((b) => b.code)).toEqual(['ALLERGEN_CONFLICT']);
    const { placeOrder } = await import('@twiggy/commerce');
    await rejection(placeOrder(ctx, user, { confirmation_id: preview.confirmation_id }), 'CONFIRMATION_SUPERSEDED');
    await rejection(previewOrder(ctx, user), 'CART_BLOCKED');
    // Removing the blocked line is always possible.
    expect((await editCart(ctx, user, { action: 'remove', dish_id: 'D2103' })).blockers).toEqual([]);
  });

  it('use the city centre when coordinates are missing and say so', async () => {
    const user = await newUser(ctx);
    await updateProfile(ctx, user, { address: { line: '14 Test Lane', city: 'Pune' } });
    expect((await getProfile(ctx, user)).address).toMatchObject({ city: 'Pune', lat: 18.5204, coordinates_are_estimated: true });
    await updateProfile(ctx, user, { address: { line: '14 Test Lane', city: 'Pune', lat: 18.5, lng: 73.8 } });
    expect((await getProfile(ctx, user)).address).toMatchObject({ lat: 18.5, coordinates_are_estimated: false });
  });
});

describe('isolation', () => {
  it('keeps two users with the same profile apart under concurrency', async () => {
    const [a, b] = await Promise.all([newUser(ctx, { budget: 2000 }), newUser(ctx, { budget: 2000 })]);
    await Promise.all([
      ...Array.from({ length: 4 }, () => addToCart(ctx, a, { dish_id: 'D2114' })),
      ...Array.from({ length: 2 }, () => addToCart(ctx, b, { dish_id: 'D0001' })),
    ]);
    const [cartA, cartB] = await Promise.all([viewCart(ctx, a), viewCart(ctx, b)]);
    expect(cartA.lines.map((l) => [l.dish_id, l.quantity])).toEqual([['D2114', 4]]);
    expect(cartB.lines.map((l) => [l.dish_id, l.quantity])).toEqual([['D0001', 2]]);
  });
});

it('blocks a cart whose restaurant closes later', async () => {
  const user = await newUser(ctx, { city: 'Hyderabad', budget: 900 });
  await addToCart(ctx, user, { dish_id: 'D0076' });
  await ctx.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, 'R004'));
  try {
    expect((await viewCart(ctx, user)).blockers.map((b) => b.code)).toEqual(['RESTAURANT_CLOSED']);
    await rejection(previewOrder(ctx, user), 'CART_BLOCKED');
  } finally {
    await ctx.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, 'R004'));
  }
});
