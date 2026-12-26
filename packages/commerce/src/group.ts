import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt } from 'drizzle-orm';
import type { z } from 'zod';
import { BusinessError, type CartLinkView, type GroupPickRequest, type GroupView } from '@twiggy/contracts';
import { type CartState, type FriendPick, assessCart, lockCart, peekCart, saveCart } from './cart.ts';
import { type CommerceContext, type FullProfile, type Principal, loadDish, loadProfile, lockProfile } from './context.ts';
import type { Executor } from './db.ts';
import { type DishRow, type FoodRules, budgetBlocker, dishBlockers, fitsFoodRules, spendingLimit } from './policy.ts';
import { carts, dishes, groupLinks, users } from './schema.ts';
import { safeName } from './text.ts';

/**
 * "Order with friends". A link lets signed-in friends add dishes to one cart.
 * Friends can change only their own picks. There is no way from here to a bill
 * or an order: those need the cart owner's own session or token.
 */
const LINK_TTL_MS = 2 * 60 * 60_000;

export interface OpenLink {
  id: string;
  expiresAt: Date;
}

/** One answer for expired, stopped, replaced and forged, so a link reveals nothing after its end. */
export const linkEnded = () =>
  new BusinessError('NOT_FOUND', 'This link has ended. The order may already be placed. Ask your friend for a new link.');

/* ---------- the person who shares ---------- */

export async function openCartLink(ctx: CommerceContext, principal: Principal): Promise<OpenLink> {
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    await lockProfile(tx, principal);
    const cart = await lockCart(tx, principal.userId, now);
    if (!cart.lines.length) throw new BusinessError('CART_EMPTY', 'Add a dish first. Friends can then add theirs from the same restaurant.');
    const [open] = await tx.select().from(groupLinks).where(and(eq(groupLinks.cartId, cart.id), gt(groupLinks.expiresAt, now)));
    if (open) return open;
    const fresh = { id: randomUUID(), createdAt: now, expiresAt: new Date(now.getTime() + LINK_TTL_MS) };
    await tx.insert(groupLinks).values({ cartId: cart.id, ...fresh }).onConflictDoUpdate({ target: groupLinks.cartId, set: fresh });
    return fresh;
  });
}

/** Friends can no longer change anything. What they already added stays until the owner removes it. */
export async function stopCartLink(ctx: CommerceContext, principal: Principal): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    await lockProfile(tx, principal);
    const cart = await lockCart(tx, principal.userId, ctx.clock.now());
    await tx.delete(groupLinks).where(eq(groupLinks.cartId, cart.id));
  });
}

export async function readCartLink(ctx: CommerceContext, principal: Principal): Promise<{ link: OpenLink | null; picks: CartLinkView['picks'] }> {
  const cart = await peekCart(ctx.db, principal.userId);
  if (!cart.id) return { link: null, picks: [] };
  const [link] = await ctx.db.select().from(groupLinks).where(and(eq(groupLinks.cartId, cart.id), gt(groupLinks.expiresAt, ctx.clock.now())));
  return {
    link: link ? { id: link.id, expiresAt: link.expiresAt } : null,
    picks: cart.picks.map((pick) => ({ dish_id: pick.dishId, name: pick.name, quantity: pick.quantity })),
  };
}

/* ---------- the friend ---------- */

interface Host extends OpenLink {
  userId: string;
  name: string;
}

async function findHost(db: Executor, linkId: string, guest: Principal, now: Date): Promise<Host> {
  const [row] = await db
    .select({ id: groupLinks.id, expiresAt: groupLinks.expiresAt, userId: users.id, name: users.name, kind: users.kind })
    .from(groupLinks)
    .innerJoin(carts, eq(carts.id, groupLinks.cartId))
    .innerJoin(users, eq(users.id, carts.userId))
    .where(and(eq(groupLinks.id, linkId), gt(groupLinks.expiresAt, now)));
  if (!row) throw linkEnded();
  if (row.userId === guest.userId) throw new BusinessError('INVALID_INPUT', 'This is your own cart. Send the link to a friend instead.');
  return { ...row, name: row.kind === 'registered' ? safeName(row.name) : 'Your friend' };
}

const withinLimit = (cart: CartState, host: FullProfile, extraPaise: number) =>
  budgetBlocker(assessCart(cart, host).totalPaise + extraPaise, spendingLimit(host, cart.constraints)) === null;
const fitsOrder = (dish: DishRow, cart: CartState, host: FullProfile) =>
  dishBlockers(dish, cart.restaurant!, { profile: host, constraints: cart.constraints, filters: {} }).length === 0;

async function describeGroup(db: Executor, host: Host, cart: CartState, hostProfile: FullProfile, guest: Principal, rules: FoodRules): Promise<GroupView> {
  const { restaurant } = cart;
  if (!restaurant) throw linkEnded();
  const mine = cart.picks.filter((pick) => pick.userId === guest.userId);
  const served = await db.select().from(dishes).where(eq(dishes.restaurantId, restaurant.id)).orderBy(desc(dishes.rating), dishes.id);
  const facts = (dish: DishRow) => ({ dish_id: dish.id, name: safeName(dish.name), price: dish.pricePaise / 100, veg_type: dish.vegType });
  return {
    host: host.name,
    restaurant: safeName(restaurant.name),
    expires_at: host.expiresAt.toISOString(),
    lines: cart.lines.map((line) => ({ name: safeName(line.dish.name), quantity: line.quantity })),
    yours: mine.map((pick) => ({ ...facts(served.find((dish) => dish.id === pick.dishId)!), quantity: pick.quantity })),
    menu: served
      .filter(
        (dish) =>
          !mine.some((pick) => pick.dishId === dish.id) && fitsFoodRules(dish, rules) && fitsOrder(dish, cart, hostProfile) &&
          withinLimit(cart, hostProfile, dish.pricePaise),
      )
      .map((dish) => ({ ...facts(dish), spice_level: dish.spiceLevel, allergens: dish.allergens })),
  };
}

export async function viewGroup(ctx: CommerceContext, guest: Principal, linkId: string): Promise<GroupView> {
  const host = await findHost(ctx.db, linkId, guest, ctx.clock.now());
  const [rules, hostProfile, cart] = await Promise.all([loadProfile(ctx.db, guest), loadProfile(ctx.db, host), peekCart(ctx.db, host.userId)]);
  return describeGroup(ctx.db, host, cart, hostProfile, guest, rules);
}

/** Sets this friend's own count of one dish. Everybody else's share of the line stays as it is. */
export async function setGroupPick(
  ctx: CommerceContext, guest: Principal, linkId: string, input: z.infer<typeof GroupPickRequest>,
): Promise<GroupView> {
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const { userId } = await findHost(tx, linkId, guest, now);
    const rules = await loadProfile(tx, guest);
    // Same lock order as every other cart write: the owner's profile, then the cart.
    const hostProfile = await lockProfile(tx, { userId });
    const cart = await lockCart(tx, userId, now);
    // The link may have ended while this request waited for the lock.
    const host = await findHost(tx, linkId, guest, now);

    const mine = cart.picks.find((pick) => pick.userId === guest.userId && pick.dishId === input.dish_id);
    const change = input.quantity - (mine?.quantity ?? 0);
    if (change === 0) return describeGroup(tx, host, cart, hostProfile, guest, rules);

    const line = cart.lines.find((entry) => entry.dish.id === input.dish_id);
    const quantity = (line?.quantity ?? 0) + change;
    const { dish, restaurant } = line && cart.restaurant ? { dish: line.dish, restaurant: cart.restaurant } : await loadDish(tx, input.dish_id);
    if (change > 0) {
      const name = safeName(dish.name);
      if (restaurant.id !== cart.restaurant?.id) {
        throw new BusinessError('RESTAURANT_CONFLICT', `${name} is not on the menu of the restaurant this order is from.`);
      }
      if (!fitsFoodRules(dish, rules)) throw new BusinessError('DIET_CONFLICT', `${name} does not fit your own food rules.`);
      // The reasons below belong to the host, so the friend is told only that there is one.
      if (!fitsOrder(dish, cart, hostProfile)) throw new BusinessError('CART_BLOCKED', `${name} does not fit the rules ${host.name} set for this order.`);
      if (!withinLimit(cart, hostProfile, dish.pricePaise * change)) {
        throw new BusinessError('BUDGET_EXCEEDED', 'That would take the order past its spending limit. Pick something cheaper, or fewer.');
      }
      if (quantity > 100) throw new BusinessError('INVALID_QUANTITY', 'One order can hold at most 100 of a dish.');
    }

    const others = cart.lines.filter((entry) => entry !== line);
    const next = { dish, quantity, limits: line?.limits ?? {} };
    const lines = quantity <= 0 ? others : line ? cart.lines.map((entry) => (entry === line ? next : entry)) : [...others, next];
    const pick: FriendPick = { userId: guest.userId, dishId: dish.id, name: safeName(input.name), quantity: input.quantity, rules };
    const picks = [...cart.picks.filter((entry) => entry !== mine), ...(input.quantity > 0 ? [pick] : [])];
    const saved = await saveCart(tx, cart, { constraints: cart.constraints, restaurant: cart.restaurant, lines, picks }, now);
    return describeGroup(tx, host, saved, hostProfile, guest, rules);
  });
}
