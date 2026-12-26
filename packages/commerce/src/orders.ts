import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import {
  BusinessError,
  type OrderHistoryResult,
  type OrderStatus,
  type OrderView,
} from '@twiggy/contracts';
import type { CartState } from './cart.ts';
import { assessCart } from './cart.ts';
import {
  type CommerceContext,
  type FullProfile,
  type Principal,
  loadProfile,
  restaurantColumns,
} from './context.ts';
import type { Executor, Tx } from './db.ts';
import { budgetBlocker, dishBlockers, spendingLimit } from './policy.ts';
import {
  type ScheduleStep,
  dishes,
  orderEvents,
  orderLines,
  orders,
  type previews,
  restaurants,
} from './schema.ts';
import { maskAddress, safeName } from './text.ts';

type OrderRow = typeof orders.$inferSelect;

const ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const newOrderId = () => `TG-${Array.from({ length: 10 }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join('')}`;

const CANCELLABLE: readonly OrderStatus[] = ['PLACED', 'ACCEPTED'];

/**
 * Status times in quoted minutes after placement. The kitchen confirms after a
 * minute, starts cooking a little later, and the rider leaves when prep ends.
 */
export function buildSchedule(placedAt: Date, prep: number, eta: number, secondsPerMinute: number): ScheduleStep[] {
  const at = (minutes: number) => new Date(placedAt.getTime() + minutes * secondsPerMinute * 1000).toISOString();
  const steps: [OrderStatus, number][] = [
    ['ACCEPTED', 1],
    ['PREPARING', Math.max(2, Math.min(5, prep / 2))],
    ['OUT_FOR_DELIVERY', prep],
    ['DELIVERED', eta],
  ];
  return steps.map(([status, minutes]) => ({ status, at: at(minutes) }));
}

async function readOrders(db: Executor, rows: readonly OrderRow[]): Promise<OrderView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [lines, events] = await Promise.all([
    db.select().from(orderLines).where(inArray(orderLines.orderId, ids)).orderBy(asc(orderLines.position)),
    db.select().from(orderEvents).where(inArray(orderEvents.orderId, ids)).orderBy(asc(orderEvents.id)),
  ]);
  return rows.map((row) => ({
    order_id: row.id,
    status: row.status,
    currency: 'INR',
    restaurant: { restaurant_id: row.restaurantId, name: safeName(row.restaurantName) },
    lines: lines
      .filter((line) => line.orderId === row.id)
      .map((line) => ({
        dish_id: line.dishId,
        name: safeName(line.name),
        quantity: line.quantity,
        price: line.pricePaise / 100,
        line_total: (line.pricePaise * line.quantity) / 100,
      })),
    total: row.totalPaise / 100,
    destination: {
      city: row.city,
      masked_address: maskAddress(row.addressLine, row.city),
      coordinates_are_estimated: row.coordinatesEstimated,
    },
    quoted_eta_minutes: row.quotedEtaMinutes,
    placed_at: row.placedAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    can_cancel: CANCELLABLE.includes(row.status),
    timeline: events
      .filter((event) => event.orderId === row.id)
      .map((event) => ({ event_id: event.id, status: event.status, at: event.at.toISOString() })),
    simulation: {
      accelerated: row.secondsPerMinute < 60,
      seconds_per_quoted_minute: row.secondsPerMinute,
      expected_delivery_at:
        row.status === 'CANCELLED' ? null : (row.schedule.find((step) => step.status === 'DELIVERED')?.at ?? null),
    },
  }));
}

export async function createOrder(
  tx: Tx,
  ctx: CommerceContext,
  input: {
    profile: FullProfile;
    cart: CartState;
    preview: typeof previews.$inferSelect;
    totalPaise: number;
    now: Date;
  },
): Promise<OrderView> {
  const { profile, cart, preview, totalPaise, now } = input;
  const { prepMinutes, etaMinutes } = assessCart(cart, profile);
  const schedule = buildSchedule(now, prepMinutes, etaMinutes, ctx.secondsPerMinute);
  const id = newOrderId();
  const [row] = await tx
    .insert(orders)
    .values({
      id,
      userId: profile.userId,
      previewId: preview.id,
      restaurantId: cart.restaurant!.id,
      restaurantName: cart.restaurant!.name,
      status: 'PLACED',
      totalPaise,
      city: profile.city,
      addressLine: profile.addressLine,
      lat: profile.lat,
      lng: profile.lng,
      coordinatesEstimated: profile.coordinatesEstimated,
      quotedEtaMinutes: etaMinutes,
      secondsPerMinute: ctx.secondsPerMinute,
      schedule,
      nextStepAt: new Date(schedule[0]!.at),
      placedAt: now,
      updatedAt: now,
    })
    .returning();
  await tx.insert(orderLines).values(
    cart.lines.map((line, position) => ({
      orderId: id,
      position,
      dishId: line.dish.id,
      name: line.dish.name,
      quantity: line.quantity,
      pricePaise: line.dish.pricePaise,
    })),
  );
  await tx.insert(orderEvents).values({ orderId: id, userId: profile.userId, status: 'PLACED', at: now });
  return (await readOrders(tx, [row!]))[0]!;
}

export function publishOrder(ctx: CommerceContext, userId: string, order: OrderView): void {
  ctx.bus.publish({ userId, eventId: order.timeline.at(-1)!.event_id, order });
}

/**
 * Applies every step that is due. The caller holds the row lock, so this and a
 * cancellation can never interleave, and repeating it does nothing.
 */
async function applyDueSteps(tx: Tx, row: OrderRow, now: Date): Promise<OrderRow> {
  if (!row.nextStepAt || row.nextStepAt > now) return row;
  const position = row.schedule.findIndex((step) => step.status === row.status);
  const due = row.schedule.slice(position + 1).filter((step) => new Date(step.at) <= now);
  const last = due.at(-1);
  if (!last) return row;
  await tx
    .insert(orderEvents)
    .values(due.map((step) => ({ orderId: row.id, userId: row.userId, status: step.status, at: new Date(step.at) })))
    .onConflictDoNothing();
  const following = row.schedule[row.schedule.findIndex((step) => step.status === last.status) + 1];
  const [updated] = await tx
    .update(orders)
    .set({
      status: last.status,
      nextStepAt: following ? new Date(following.at) : null,
      updatedAt: new Date(last.at),
    })
    .where(eq(orders.id, row.id))
    .returning();
  return updated!;
}

/** One simulator tick. Safe to run in several processes and after a restart. */
export async function advanceDueOrders(ctx: CommerceContext, batch = 100): Promise<number> {
  const changed = await ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const due = await tx
      .select()
      .from(orders)
      .where(lte(orders.nextStepAt, now))
      .orderBy(asc(orders.nextStepAt))
      .limit(batch)
      .for('update', { skipLocked: true });
    const updated: OrderRow[] = [];
    for (const row of due) updated.push(await applyDueSteps(tx, row, now));
    const views = await readOrders(tx, updated);
    return updated.map((row, index) => ({ userId: row.userId, order: views[index]! }));
  });
  for (const { userId, order } of changed) publishOrder(ctx, userId, order);
  return changed.length;
}

const notFound = () =>
  new BusinessError('ORDER_NOT_FOUND', 'You have no order with that ID.', {
    next_action: 'Use the order_id returned by place_order.',
  });

async function lockOwnedOrder(tx: Tx, principal: Principal, orderId: string): Promise<OrderRow> {
  const [row] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, principal.userId)))
    .for('update');
  if (!row) throw notFound();
  return row;
}

export async function trackOrder(ctx: CommerceContext, principal: Principal, orderId: string): Promise<OrderView> {
  const { order, advanced } = await ctx.db.transaction(async (tx) => {
    const row = await lockOwnedOrder(tx, principal, orderId);
    const current = await applyDueSteps(tx, row, ctx.clock.now());
    return { order: (await readOrders(tx, [current]))[0]!, advanced: current.status !== row.status };
  });
  if (advanced) publishOrder(ctx, principal.userId, order);
  return order;
}

export async function cancelOrder(ctx: CommerceContext, principal: Principal, orderId: string): Promise<OrderView> {
  const now = ctx.clock.now();
  const { order, advanced, refused } = await ctx.db.transaction(async (tx) => {
    const row = await lockOwnedOrder(tx, principal, orderId);
    const current = await applyDueSteps(tx, row, now);
    if (!CANCELLABLE.includes(current.status)) {
      return {
        order: (await readOrders(tx, [current]))[0]!,
        advanced: current.status !== row.status,
        refused: true,
      };
    }
    await tx.insert(orderEvents).values({ orderId, userId: principal.userId, status: 'CANCELLED', at: now });
    const [cancelled] = await tx
      .update(orders)
      .set({ status: 'CANCELLED', nextStepAt: null, updatedAt: now })
      .where(eq(orders.id, orderId))
      .returning();
    return { order: (await readOrders(tx, [cancelled!]))[0]!, advanced: true, refused: false };
  });
  if (advanced) publishOrder(ctx, principal.userId, order);
  if (!refused) return order;
  if (order.status === 'CANCELLED') {
    throw new BusinessError('ALREADY_CANCELLED', 'This order is already cancelled.', { details: { status: order.status } });
  }
  const stage = { PREPARING: 'being prepared', OUT_FOR_DELIVERY: 'out for delivery', DELIVERED: 'delivered' } as const;
  throw new BusinessError(
    'CANCEL_TOO_LATE',
    `It is too late to cancel: the order is already ${stage[order.status as keyof typeof stage]}.`,
    { details: { status: order.status } },
  );
}

export async function listOrders(ctx: CommerceContext, principal: Principal, limit = 20): Promise<OrderView[]> {
  const rows = await ctx.db
    .select()
    .from(orders)
    .where(eq(orders.userId, principal.userId))
    .orderBy(desc(orders.placedAt))
    .limit(limit);
  return readOrders(ctx.db, rows);
}

/** Latest state of every order that changed after an event ID, for SSE resume. */
export async function ordersSince(
  ctx: CommerceContext,
  principal: Principal,
  afterEventId: number,
): Promise<{ eventId: number; order: OrderView }[]> {
  const changed = await ctx.db
    .select({ orderId: orderEvents.orderId, eventId: sql<string>`max(${orderEvents.id})` })
    .from(orderEvents)
    .where(and(eq(orderEvents.userId, principal.userId), gt(orderEvents.id, afterEventId)))
    .groupBy(orderEvents.orderId);
  if (changed.length === 0) return [];
  const rows = await ctx.db
    .select()
    .from(orders)
    .where(and(eq(orders.userId, principal.userId), inArray(orders.id, changed.map((row) => row.orderId))));
  const views = await readOrders(ctx.db, rows);
  return views
    .map((order) => ({ eventId: Number(changed.find((row) => row.orderId === order.order_id)!.eventId), order }))
    .sort((a, b) => a.eventId - b.eventId);
}

export async function orderHistory(ctx: CommerceContext, principal: Principal, limit = 5): Promise<OrderHistoryResult> {
  const profile = await loadProfile(ctx.db, principal);
  const mine = and(eq(orders.userId, principal.userId), eq(orders.status, 'DELIVERED'));
  const [recent, [count], rows] = await Promise.all([
    ctx.db.select().from(orders).where(eq(orders.userId, principal.userId)).orderBy(desc(orders.placedAt)).limit(3),
    ctx.db.select({ total: sql<number>`count(*)::int` }).from(orders).where(mine),
    ctx.db
      .select({
        dishId: orderLines.dishId,
        times: sql<number>`count(distinct ${orders.id})::int`,
        last: sql<string>`max(${orders.placedAt})`,
      })
      .from(orderLines)
      .innerJoin(orders, eq(orderLines.orderId, orders.id))
      .where(mine)
      .groupBy(orderLines.dishId)
      .orderBy(desc(sql`count(distinct ${orders.id})`), desc(sql`max(${orders.placedAt})`), asc(orderLines.dishId))
      .limit(limit),
  ]);
  const summary = {
    delivered_orders: count!.total,
    recent_orders: recent.map((row) => ({
      order_id: row.id,
      status: row.status,
      restaurant_name: safeName(row.restaurantName),
      total: row.totalPaise / 100,
      placed_at: row.placedAt.toISOString(),
    })),
  };
  if (rows.length === 0) return { ...summary, favourites: [] };
  const current = await ctx.db
    .select({ dish: dishes, restaurant: restaurantColumns })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(inArray(dishes.id, rows.map((row) => row.dishId)));
  return {
    ...summary,
    favourites: rows.flatMap((row) => {
      const match = current.find(({ dish }) => dish.id === row.dishId);
      if (!match) return [];
      const { dish, restaurant } = match;
      const blockers = dishBlockers(dish, restaurant, { profile, constraints: {}, filters: {} });
      const budget = budgetBlocker(dish.pricePaise, spendingLimit(profile, {}));
      if (budget) blockers.push({ ...budget, dish_id: dish.id });
      return [
        {
          dish_id: dish.id,
          name: safeName(dish.name),
          restaurant_id: restaurant.id,
          restaurant_name: safeName(restaurant.name),
          times_ordered: row.times,
          last_ordered_at: new Date(row.last).toISOString(),
          current_price: dish.pricePaise / 100,
          eligible_now: blockers.length === 0,
          blocked_reasons: blockers,
        },
      ];
    }),
  };
}

/** Name words from the catalogue, so the agent can tell food from filler. */
export async function catalogueNames(db: Executor): Promise<{ dishes: string[]; restaurants: string[] }> {
  const [dishRows, restaurantRows] = await Promise.all([
    db.selectDistinct({ name: dishes.name }).from(dishes),
    db.selectDistinct({ name: restaurants.name }).from(restaurants),
  ]);
  return { dishes: dishRows.map((row) => row.name), restaurants: restaurantRows.map((row) => row.name) };
}
