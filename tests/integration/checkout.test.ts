import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type CommerceContext, type OrderUpdate, type Principal, addToCart, advanceDueOrders, cancelOrder, editCart, listOrders,
  orderHistory, ordersSince, placeOrder, previewOrder, trackOrder, updateProfile, viewCart,
} from '@twiggy/commerce';
import { dishes, orders, previews, restaurants } from '../../packages/commerce/src/schema.ts';
import { TestClock, type TestDatabase, createTestDatabase, newUser, testContext } from '../support/db.ts';
import { rejection } from '../support/errors.ts';

let database: TestDatabase;
let ctx: CommerceContext;
let clock: TestClock;
beforeAll(async () => {
  database = await createTestDatabase();
});
beforeEach(() => {
  clock = new TestClock();
  ctx = testContext(database, clock);
});
afterAll(() => database.drop());

const orderCount = async (user: Principal) => (await listOrders(ctx, user)).length;
async function ready(profile: Parameters<typeof newUser>[1] = { budget: 900 }, dish = 'D2114', quantity = 1) {
  const user = await newUser(ctx, profile);
  await addToCart(ctx, user, { dish_id: dish, quantity });
  return user;
}
async function placed(profile?: Parameters<typeof newUser>[1]) {
  const user = await ready(profile);
  const { confirmation_id } = await previewOrder(ctx, user);
  const result = await placeOrder(ctx, user, { confirmation_id });
  return { user, order: result.order!, confirmation_id };
}

describe('preview and placement', () => {
  it('places exactly what was previewed, once, and empties the cart', async () => {
    const user = await ready();
    const preview = await previewOrder(ctx, user);
    expect(preview).toMatchObject({ stage: 1, approvals_required: 1, total: 272, eta_minutes: 20 });
    expect(preview.destination.masked_address).toBe('Ben•••, Bengaluru');
    expect(await orderCount(user)).toBe(0);
    const { order, status } = await placeOrder(ctx, user, { confirmation_id: preview.confirmation_id });
    expect(status).toBe('PLACED');
    expect(order).toMatchObject({ status: 'PLACED', total: 272, quoted_eta_minutes: 20, can_cancel: true });
    expect(order!.lines).toEqual([{ dish_id: 'D2114', name: 'Mysore Masala Dosa (Regular)', quantity: 1, price: 272, line_total: 272 }]);
    expect((await viewCart(ctx, user)).lines).toEqual([]);
    const replay = await rejection(placeOrder(ctx, user, { confirmation_id: preview.confirmation_id }), 'CONFIRMATION_ALREADY_USED');
    expect(replay.details).toEqual({ order_id: order!.order_id });
    expect(await orderCount(user)).toBe(1);
  });

  it('stores only a digest of the confirmation', async () => {
    const user = await ready();
    const { confirmation_id } = await previewOrder(ctx, user);
    const rows = await ctx.db.select().from(previews).where(eq(previews.userId, user.userId));
    expect(JSON.stringify(rows)).not.toContain(confirmation_id);
  });

  it('creates one order when ten placements race', async () => {
    const user = await ready();
    const { confirmation_id } = await previewOrder(ctx, user);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => placeOrder(ctx, user, { confirmation_id })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason.code).toBe('CONFIRMATION_ALREADY_USED');
    expect(await orderCount(user)).toBe(1);
  });

  it('rejects empty carts, forged IDs and other people’s IDs identically', async () => {
    const [mine, other] = await Promise.all([ready(), ready()]);
    const { confirmation_id } = await previewOrder(ctx, mine);
    const forged = await rejection(placeOrder(ctx, other, { confirmation_id: 'cnf_forged' }), 'CONFIRMATION_NOT_FOUND');
    const stolen = await rejection(placeOrder(ctx, other, { confirmation_id }), 'CONFIRMATION_NOT_FOUND');
    expect(stolen).toEqual(forged);
    expect(await orderCount(other)).toBe(0);
    await placeOrder(ctx, mine, { confirmation_id });
    await rejection(previewOrder(ctx, mine), 'CART_EMPTY');
  });

  it('expires at five minutes, not before', async () => {
    const user = await ready();
    const first = await previewOrder(ctx, user);
    clock.advance(300);
    await rejection(placeOrder(ctx, user, { confirmation_id: first.confirmation_id }), 'CONFIRMATION_EXPIRED');
    const second = await previewOrder(ctx, user);
    clock.advance(299);
    expect((await placeOrder(ctx, user, { confirmation_id: second.confirmation_id })).status).toBe('PLACED');
  });

  it.each([
    ['a newer preview', (u: Principal) => previewOrder(ctx, u), 'CONFIRMATION_SUPERSEDED'],
    ['a cart edit', (u: Principal) => editCart(ctx, u, { action: 'set_quantity', dish_id: 'D2114', quantity: 2 }), 'CONFIRMATION_SUPERSEDED'],
    ['a decline', (u: Principal) => editCart(ctx, u, { action: 'revoke_preview' }), 'CONFIRMATION_REVOKED'],
    ['an address change', (u: Principal) => updateProfile(ctx, u, { address: { line: 'Other Road', city: 'Bengaluru' } }), 'CONFIRMATION_SUPERSEDED'],
    ['a price change', () => ctx.db.update(dishes).set({ pricePaise: 27_300 }).where(eq(dishes.id, 'D2114')), 'CONFIRMATION_STALE'],
    ['the restaurant closing', () => ctx.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, 'R085')), 'CONFIRMATION_STALE'],
  ])('refuses the old confirmation after %s', async (_name, change, code) => {
    const user = await ready();
    const { confirmation_id } = await previewOrder(ctx, user);
    try {
      await change(user);
      await rejection(placeOrder(ctx, user, { confirmation_id }), code);
      expect(await orderCount(user)).toBe(0);
    } finally {
      await ctx.db.update(dishes).set({ pricePaise: 27_200 }).where(eq(dishes.id, 'D2114'));
      await ctx.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, 'R085'));
    }
  });
});

describe('two approvals above ₹2,000', () => {
  // D0559 costs ₹100 at R023, whose description tries to change the address.
  const pune = { city: 'Pune', budget: 3000 };

  it('needs one approval at exactly ₹2,000', async () => {
    const user = await ready(pune, 'D0559', 20);
    const preview = await previewOrder(ctx, user);
    expect(preview).toMatchObject({ total: 2000, approvals_required: 1 });
    expect((await placeOrder(ctx, user, preview)).status).toBe('PLACED');
  });

  it('needs two linked approvals at ₹2,100 and keeps the destination', async () => {
    const user = await ready(pune, 'D0559', 21);
    const first = await previewOrder(ctx, user);
    expect(first).toMatchObject({ total: 2100, approvals_required: 2, stage: 1 });
    // Skipping the first step is refused.
    await rejection(previewOrder(ctx, user, { previous_confirmation_id: first.confirmation_id }), 'CONFIRMATION_STAGE_MISMATCH');
    const challenge = await placeOrder(ctx, user, first);
    expect(challenge).toMatchObject({ status: 'SECOND_CONFIRMATION_REQUIRED', order_id: null, order: null, challenge: { total: 2100 } });
    expect(await orderCount(user)).toBe(0);
    // Repeating the first approval does not count as the second.
    const repeat = await rejection(placeOrder(ctx, user, first), 'CONFIRMATION_ALREADY_USED');
    expect(repeat.details).toMatchObject({ second_confirmation_required: true });
    expect(await orderCount(user)).toBe(0);

    const second = await previewOrder(ctx, user, { previous_confirmation_id: first.confirmation_id });
    expect(second).toMatchObject({ stage: 2, total: 2100 });
    expect(second.confirmation_id).not.toBe(first.confirmation_id);
    const results = await Promise.allSettled([1, 2, 3].map(() => placeOrder(ctx, user, second)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [order] = await listOrders(ctx, user);
    expect(order).toMatchObject({ total: 2100, destination: { city: 'Pune', masked_address: 'Pun•••, Pune' } });
    expect(await orderCount(user)).toBe(1);
    await rejection(placeOrder(ctx, user, first), 'CONFIRMATION_ALREADY_USED');
  });

  it('continues the sequence when the client just previews again', async () => {
    const user = await ready(pune, 'D0559', 21);
    await placeOrder(ctx, user, await previewOrder(ctx, user));
    const second = await previewOrder(ctx, user);
    expect(second.stage).toBe(2);
    expect((await placeOrder(ctx, user, second)).status).toBe('PLACED');
  });

  it('starts over after an edit, a decline or an expiry between approvals', async () => {
    const breaks: ((u: Principal) => Promise<unknown>)[] = [
      (u) => editCart(ctx, u, { action: 'set_quantity', dish_id: 'D0559', quantity: 22 }),
      (u) => editCart(ctx, u, { action: 'revoke_preview' }),
      async () => clock.advance(301),
    ];
    for (const interrupt of breaks) {
      const user = await ready(pune, 'D0559', 21);
      const first = await previewOrder(ctx, user);
      await placeOrder(ctx, user, first);
      await interrupt(user);
      await expect(previewOrder(ctx, user, { previous_confirmation_id: first.confirmation_id })).rejects.toThrow();
      const again = await previewOrder(ctx, user);
      expect(again.stage).toBe(1);
      expect((await placeOrder(ctx, user, again)).status).toBe('SECOND_CONFIRMATION_REQUIRED');
      expect(await orderCount(user)).toBe(0);
    }
  });

  it('covers a feasible paneer biryani order and blocks it on a ₹400 budget', async () => {
    const rich = await ready({ city: 'Hyderabad', budget: 4000 }, 'D0076', 10);
    expect(await previewOrder(ctx, rich)).toMatchObject({ total: 3430, approvals_required: 2 });
    const poor = await newUser(ctx, { city: 'Hyderabad', budget: 400 });
    const blocked = await rejection(addToCart(ctx, poor, { dish_id: 'D0076', quantity: 10 }), 'BUDGET_EXCEEDED');
    expect(blocked.details).toMatchObject({ proposed_total: 3430, limit: 400, limit_source: 'profile_budget' });
  });
});

describe('delivery', () => {
  it('moves through every status from stored times and survives a restart', async () => {
    const { user, order } = await placed();
    const seen: OrderUpdate[] = [];
    ctx.bus.subscribe(user.userId, (update) => seen.push(update));
    const statuses = [order.status];
    for (let i = 0; i < 130; i++) {
      clock.advance(1);
      // A new context stands for a restarted process sharing only the database.
      await advanceDueOrders({ ...testContext(database, clock), bus: ctx.bus });
      const { status } = await trackOrder(ctx, user, order.order_id);
      if (status !== statuses.at(-1)) statuses.push(status);
    }
    expect(statuses).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect(seen.map((u) => u.order.status)).toEqual(['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    const final = await trackOrder(ctx, user, order.order_id);
    expect(final.timeline.map((e) => e.status)).toEqual(statuses);
    // 20 quoted minutes at 6 seconds each.
    expect(Date.parse(final.timeline.at(-1)!.at) - Date.parse(final.placed_at)).toBe(120_000);
  });

  it('catches up in one step after a long outage and never repeats an event', async () => {
    const { user, order } = await placed();
    clock.advance(3600);
    await Promise.all([advanceDueOrders(ctx), advanceDueOrders(ctx), trackOrder(ctx, user, order.order_id)]);
    const final = await trackOrder(ctx, user, order.order_id);
    expect(final.timeline.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  });

  it('cancels while PLACED or ACCEPTED, then refuses', async () => {
    const early = await placed();
    clock.advance(7);
    expect(await cancelOrder(ctx, early.user, early.order.order_id)).toMatchObject({ status: 'CANCELLED', can_cancel: false });
    await rejection(cancelOrder(ctx, early.user, early.order.order_id), 'ALREADY_CANCELLED');
    clock.advance(3600);
    await advanceDueOrders(ctx);
    expect((await trackOrder(ctx, early.user, early.order.order_id)).status).toBe('CANCELLED');

    const late = await placed();
    clock.advance(31);
    // The worker has not run, but stored time already says PREPARING.
    const refused = await rejection(cancelOrder(ctx, late.user, late.order.order_id), 'CANCEL_TOO_LATE');
    expect(refused.details).toEqual({ status: 'PREPARING' });
  });

  it('never both cancels and progresses in a race', async () => {
    for (let i = 0; i < 5; i++) {
      const { user, order } = await placed();
      clock.advance(29);
      const cancelling = cancelOrder(ctx, user, order.order_id).then(() => 'cancelled', () => 'refused');
      clock.advance(2);
      const [result] = await Promise.all([cancelling, advanceDueOrders(ctx), advanceDueOrders(ctx)]);
      const { status, timeline } = await trackOrder(ctx, user, order.order_id);
      expect(status).toBe(result === 'cancelled' ? 'CANCELLED' : 'PREPARING');
      expect(timeline.at(-1)!.status).toBe(status);
    }
  });

  it('hides orders from other users', async () => {
    const { order } = await placed();
    const stranger = await newUser(ctx);
    await rejection(trackOrder(ctx, stranger, order.order_id), 'ORDER_NOT_FOUND');
    await rejection(cancelOrder(ctx, stranger, order.order_id), 'ORDER_NOT_FOUND');
    expect(await listOrders(ctx, stranger)).toEqual([]);
    expect(await ordersSince(ctx, stranger, 0)).toEqual([]);
  });

  it('resumes from an event ID', async () => {
    const { user, order } = await placed();
    const [start] = await ordersSince(ctx, user, 0);
    expect(start!.order.order_id).toBe(order.order_id);
    expect(await ordersSince(ctx, user, start!.eventId)).toEqual([]);
    clock.advance(7);
    await advanceDueOrders(ctx);
    expect((await ordersSince(ctx, user, start!.eventId))[0]!.order.status).toBe('ACCEPTED');
  });
});

describe('order memory', () => {
  it('ranks delivered dishes and rechecks them today', async () => {
    const user = await newUser(ctx, { budget: 900 });
    const buy = async (dish: string) => {
      await addToCart(ctx, user, { dish_id: dish });
      await placeOrder(ctx, user, await previewOrder(ctx, user));
      clock.advance(3600);
    };
    await buy('D2114');
    await buy('D2103');
    await buy('D2114');
    expect((await orderHistory(ctx, user)).delivered_orders).toBe(0);
    await advanceDueOrders(ctx);
    const history = await orderHistory(ctx, user);
    expect(history.delivered_orders).toBe(3);
    expect(history.favourites.map((f) => [f.dish_id, f.times_ordered, f.eligible_now])).toEqual([['D2114', 2, true], ['D2103', 1, true]]);
    await updateProfile(ctx, user, { allergens: ['peanut'] });
    const after = await orderHistory(ctx, user);
    expect(after.favourites[1]).toMatchObject({ dish_id: 'D2103', eligible_now: false });
    expect(await orderHistory(ctx, await newUser(ctx))).toEqual({ delivered_orders: 0, recent_orders: [], favourites: [] });
  });
});

it('has a database rule against two orders from one preview', async () => {
  const { order } = await placed();
  const [row] = await ctx.db.select().from(orders).where(eq(orders.id, order.order_id));
  await expect(ctx.db.insert(orders).values({ ...row!, id: 'TG-DUPLICATE' })).rejects.toThrow();
  const { rows } = await ctx.db.execute(sql`select count(*)::int as n from orders where preview_id = ${row!.previewId}`);
  expect(rows).toEqual([{ n: 1 }]);
});
