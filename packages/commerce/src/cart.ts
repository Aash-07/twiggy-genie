import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import {
  type AddToCartInput,
  type Blocker,
  BusinessError,
  type CartView,
  type EditCartInput,
} from '@twiggy/contracts';
import { dishFacts } from './catalogue.ts';
import {
  type CommerceContext,
  type FullProfile,
  type Principal,
  loadDish,
  loadProfile,
  lockProfile,
  restaurantColumns,
} from './context.ts';
import type { Executor, Tx } from './db.ts';
import {
  type DishRow,
  type LineLimits,
  type RestaurantRow,
  type StoredConstraints,
  budgetBlocker,
  type FoodRules,
  cartEta,
  constraintsView,
  dishBlockers,
  fitsFoodRules,
  parseConstraints,
  spendingLimit,
  tighten,
  travelMinutes,
} from './policy.ts';
import { cartItems, carts, dishes, groupLinks, groupPicks, idempotencyKeys, previews, profiles, restaurants } from './schema.ts';
import { safeName } from './text.ts';

type AddInput = z.infer<typeof AddToCartInput>;
type EditInput = z.infer<typeof EditCartInput>;

export interface CartLineRow {
  dish: DishRow;
  quantity: number;
  limits: LineLimits;
}

/** Part of a line that an invited friend asked for, with the food rules it has to keep meeting. */
export interface FriendPick {
  userId: string;
  dishId: string;
  name: string;
  quantity: number;
  rules: FoodRules;
}

export interface CartState {
  id: string;
  version: number;
  constraints: StoredConstraints;
  restaurant: RestaurantRow | null;
  lines: CartLineRow[];
  picks: FriendPick[];
}
/** Picks are optional in a proposed cart: saving keeps the ones that still have a line. */
type Proposed = Omit<CartState, 'id' | 'picks'> & { picks?: FriendPick[] };

const EMPTY: Omit<CartState, 'id'> = { version: 1, constraints: {}, restaurant: null, lines: [], picks: [] };

async function readLines(db: Executor, cartId: string): Promise<CartLineRow[]> {
  return db
    .select({ dish: dishes, quantity: cartItems.quantity, limits: cartItems.limits })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cartId))
    .orderBy(asc(cartItems.position));
}

const readPicks = (db: Executor, cartId: string): Promise<FriendPick[]> =>
  db
    .select({
      userId: groupPicks.userId, dishId: groupPicks.dishId, name: groupPicks.name, quantity: groupPicks.quantity,
      rules: { diet: profiles.diet, allergens: profiles.allergens },
    })
    .from(groupPicks)
    .innerJoin(profiles, eq(profiles.userId, groupPicks.userId))
    .where(eq(groupPicks.cartId, cartId))
    .orderBy(asc(groupPicks.position));

async function readState(db: Executor, cart: typeof carts.$inferSelect, lockShare = false): Promise<CartState> {
  const lines = await readLines(db, cart.id);
  const picks = await readPicks(db, cart.id);
  let restaurant: RestaurantRow | null = null;
  if (cart.restaurantId) {
    const query = db.select(restaurantColumns).from(restaurants).where(eq(restaurants.id, cart.restaurantId));
    // Holding a share lock stops the restaurant from closing halfway through checkout.
    restaurant = (await (lockShare ? query.for('share') : query))[0] ?? null;
  }
  return { id: cart.id, version: cart.version, constraints: cart.constraints, restaurant, lines, picks };
}

export async function peekCart(db: Executor, userId: string): Promise<CartState> {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
  return cart ? readState(db, cart) : { id: '', ...EMPTY };
}

/** Call after lockProfile. Creates the cart on first use. */
export async function lockCart(tx: Tx, userId: string, now: Date, lockShare = false): Promise<CartState> {
  await tx.insert(carts).values({ userId, constraints: {}, updatedAt: now }).onConflictDoNothing();
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
  return readState(tx, cart!, lockShare);
}

export interface Assessment {
  blockers: Blocker[];
  totalPaise: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
}

/** Recomputes every rule from database rows. Used by view, edit, preview and placement. */
export function assessCart(cart: Proposed, profile: FullProfile): Assessment {
  const { restaurant, lines, constraints } = cart;
  const totalPaise = lines.reduce((sum, line) => sum + line.dish.pricePaise * line.quantity, 0);
  if (!restaurant || lines.length === 0) {
    return { blockers: [], totalPaise: 0, prepMinutes: 0, travelMinutes: 0, etaMinutes: 0 };
  }
  const blockers = lines.flatMap((line) =>
    dishBlockers(line.dish, restaurant, { profile, constraints, filters: line.limits }),
  );
  for (const pick of cart.picks ?? []) {
    const line = lines.find((entry) => entry.dish.id === pick.dishId);
    // Their name is their own text and their allergy is their own business, so neither is in the message.
    if (line && !fitsFoodRules(line.dish, pick.rules)) {
      blockers.push({
        code: 'CART_BLOCKED', dish_id: line.dish.id,
        message: `A friend asked for ${safeName(line.dish.name)}, and it no longer fits their food rules. Remove it to go on.`,
      });
    }
  }
  const budget = budgetBlocker(totalPaise, spendingLimit(profile, constraints));
  if (budget) blockers.push(budget);
  const prep = lines.map((line) => line.dish.prepMinutes);
  const travel = travelMinutes(restaurant, profile);
  return {
    blockers,
    totalPaise,
    prepMinutes: Math.max(...prep),
    travelMinutes: travel,
    etaMinutes: cartEta(prep, travel),
  };
}

export function cartView(cart: Omit<CartState, 'id'>, profile: FullProfile): CartView {
  const assessment = assessCart(cart, profile);
  const limit = spendingLimit(profile, cart.constraints);
  const { restaurant } = cart;
  return {
    cart_version: cart.version,
    currency: 'INR',
    restaurant: restaurant && {
      restaurant_id: restaurant.id,
      name: safeName(restaurant.name),
      is_open: restaurant.isOpen,
    },
    lines: restaurant
      ? cart.lines.map((line) => ({
          ...dishFacts(line.dish, restaurant, profile),
          quantity: line.quantity,
          line_total: (line.dish.pricePaise * line.quantity) / 100,
        }))
      : [],
    item_count: cart.lines.reduce((sum, line) => sum + line.quantity, 0),
    subtotal: assessment.totalPaise / 100,
    delivery_fee: 0,
    taxes: 0,
    total: assessment.totalPaise / 100,
    spending_limit: limit.paise / 100,
    spending_limit_exclusive: limit.exclusive,
    spending_limit_source: limit.source,
    prep_minutes: assessment.prepMinutes,
    travel_minutes: assessment.travelMinutes,
    eta_minutes: assessment.etaMinutes,
    constraints: constraintsView(profile, cart.constraints),
    blockers: assessment.blockers,
  };
}

export async function viewCart(ctx: CommerceContext, principal: Principal): Promise<CartView> {
  const [profile, cart] = await Promise.all([loadProfile(ctx.db, principal), peekCart(ctx.db, principal.userId)]);
  return cartView(cart, profile);
}

/** Reject with the most useful reason first and leave the stored cart untouched. */
function rejectIfBlocked(next: Proposed, profile: FullProfile, focus?: string): void {
  const { blockers } = assessCart(next, profile);
  if (blockers.length === 0) return;
  const order: Blocker['code'][] = ['ALLERGEN_CONFLICT', 'DIET_CONFLICT', 'OUT_OF_CITY', 'RESTAURANT_CLOSED'];
  const weight = (blocker: Blocker) =>
    (order.includes(blocker.code) ? order.indexOf(blocker.code) : order.length) +
    (focus && blocker.dish_id && blocker.dish_id !== focus ? 10 : 0);
  const [first] = [...blockers].sort((a, b) => weight(a) - weight(b));
  const advice: Partial<Record<Blocker['code'], string>> = {
    ALLERGEN_CONFLICT: 'Offer a dish without that allergen. The profile cannot be relaxed here.',
    DIET_CONFLICT: 'Offer a dish that fits the diet. The profile cannot be relaxed here.',
    BUDGET_EXCEEDED:
      'Offer a cheaper dish or a smaller quantity. Only the user can change their budget, in their profile.',
    RESTAURANT_CLOSED: 'Search again for an open restaurant.',
    OUT_OF_CITY: 'Search again in the delivery city.',
  };
  throw new BusinessError(first!.code, `${first!.message} The cart was not changed.`, {
    next_action: advice[first!.code] ?? 'Offer a dish that meets the stated limits.',
    details: { ...(first!.details ?? {}), cart_unchanged: true },
    blockers,
  });
}

function checkVersion(cart: CartState, expected: number | undefined): void {
  if (expected !== undefined && expected !== cart.version) {
    throw new BusinessError('VERSION_CONFLICT', 'The cart changed since you last read it. Nothing was changed now.', {
      next_action: 'Call view_cart, then retry with the current cart_version.',
      details: { expected, current: cart.version },
    });
  }
}

/** The host decides how much is in the cart. When a line shrinks, the latest pick gives way first. */
function picksWithin(picks: readonly FriendPick[], lines: readonly CartLineRow[]): FriendPick[] {
  const room = new Map(lines.map((line) => [line.dish.id, line.quantity]));
  return picks.flatMap((pick) => {
    const quantity = Math.min(pick.quantity, room.get(pick.dishId) ?? 0);
    room.set(pick.dishId, (room.get(pick.dishId) ?? 0) - quantity);
    return quantity > 0 ? [{ ...pick, quantity }] : [];
  });
}

/** Replaces the stored cart, bumps its version and invalidates open previews. */
export async function saveCart(tx: Tx, previous: CartState, next: Omit<Proposed, 'version'>, now: Date): Promise<CartState> {
  const picks = picksWithin(next.picks ?? previous.picks, next.lines);
  const saved: CartState = { ...next, picks, id: previous.id, version: previous.version + 1 };
  // An invitation is to one restaurant's order. It ends when that order is placed, emptied or replaced.
  if (!next.lines.length || (previous.lines.length && next.restaurant?.id !== previous.restaurant?.id)) {
    await tx.delete(groupLinks).where(eq(groupLinks.cartId, previous.id));
  }
  if (previous.picks.length || picks.length) {
    await tx.delete(groupPicks).where(eq(groupPicks.cartId, previous.id));
    if (picks.length) {
      await tx
        .insert(groupPicks)
        .values(picks.map(({ userId, dishId, name, quantity }) => ({ cartId: previous.id, userId, dishId, name, quantity })));
    }
  }
  const before = new Map(previous.lines.map((line) => [line.dish.id, line]));
  const keep = new Set(next.lines.map((line) => line.dish.id));
  const removed = [...before.keys()].filter((id) => !keep.has(id));
  if (removed.length) {
    await tx.delete(cartItems).where(and(eq(cartItems.cartId, previous.id), inArray(cartItems.dishId, removed)));
  }
  for (const line of next.lines) {
    if (before.has(line.dish.id)) {
      await tx
        .update(cartItems)
        .set({ quantity: line.quantity, limits: line.limits })
        .where(and(eq(cartItems.cartId, previous.id), eq(cartItems.dishId, line.dish.id)));
    } else {
      await tx
        .insert(cartItems)
        .values({ cartId: previous.id, dishId: line.dish.id, quantity: line.quantity, limits: line.limits });
    }
  }
  await tx
    .update(carts)
    .set({
      restaurantId: next.lines.length ? (next.restaurant?.id ?? null) : null,
      constraints: next.constraints,
      version: saved.version,
      updatedAt: now,
    })
    .where(eq(carts.id, previous.id));
  await closePreviews(tx, previous.id, 'superseded');
  return { ...saved, restaurant: next.lines.length ? next.restaurant : null };
}

export async function emptyCart(tx: Tx, cart: CartState, now: Date): Promise<void> {
  await saveCart(tx, cart, { constraints: {}, restaurant: null, lines: [] }, now);
}

export async function closePreviews(tx: Tx, cartId: string, status: 'superseded' | 'revoked'): Promise<number> {
  const rows = await tx
    .update(previews)
    .set({ status })
    .where(and(eq(previews.cartId, cartId), inArray(previews.status, ['active', 'approved_first'])))
    .returning({ id: previews.id });
  return rows.length;
}

/** Runs a write once per request_id. A retry gets the stored result back. */
async function once(
  tx: Tx,
  principal: Principal,
  requestId: string | undefined,
  payload: unknown,
  now: Date,
  run: () => Promise<CartView>,
): Promise<CartView> {
  if (requestId === undefined) return run();
  const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('base64url');
  const owner = and(eq(idempotencyKeys.userId, principal.userId), eq(idempotencyKeys.requestId, requestId));
  const [stored] = await tx.select().from(idempotencyKeys).where(owner);
  if (stored) {
    if (stored.fingerprint !== fingerprint) {
      throw new BusinessError('REQUEST_ID_REUSED', 'That request_id was already used for a different change.', {
        next_action: 'Use a new request_id for a new change.',
      });
    }
    return { ...(stored.response as CartView), replayed: true };
  }
  const response = await run();
  await tx
    .insert(idempotencyKeys)
    .values({ userId: principal.userId, requestId, fingerprint, response, createdAt: now });
  return response;
}

export async function addToCart(ctx: CommerceContext, principal: Principal, input: AddInput): Promise<CartView> {
  const { request_id: requestId, ...payload } = input;
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const profile = await lockProfile(tx, principal);
    return once(tx, principal, requestId, { tool: 'add_to_cart', ...payload }, now, async () => {
      const cart = await lockCart(tx, principal.userId, now);
      checkVersion(cart, input.cart_version);
      const { dish, restaurant } = await loadDish(tx, input.dish_id);
      const { order, line } = parseConstraints(input.constraints);
      const quantity = input.quantity ?? 1;

      const otherRestaurant = cart.lines.length > 0 && cart.restaurant?.id !== restaurant.id;
      if (otherRestaurant && !input.replace_cart) {
        // Report a rule violation first: asking to replace a cart for a dish
        // that would be refused anyway wastes the user's answer.
        rejectIfBlocked(
          { version: 1, constraints: order, restaurant, lines: [{ dish, quantity, limits: line }] },
          profile,
          dish.id,
        );
        throw new BusinessError(
          'RESTAURANT_CONFLICT',
          `The cart has items from ${safeName(cart.restaurant!.name)}. One order can use one restaurant. The cart was not changed.`,
          {
            next_action: `Ask whether to replace the cart with ${safeName(dish.name)} from ${safeName(restaurant.name)}. If yes, retry with replace_cart=true.`,
            details: { current_restaurant_id: cart.restaurant!.id, requested_restaurant_id: restaurant.id },
          },
        );
      }

      const fresh = input.replace_cart === true || otherRestaurant || cart.lines.length === 0;
      const lines = fresh ? [] : cart.lines.map((existing) => ({ ...existing }));
      const same = lines.find((existing) => existing.dish.id === dish.id);
      if (same) {
        same.quantity += quantity;
        same.limits = { ...same.limits, ...line };
      } else {
        lines.push({ dish, quantity, limits: line });
      }
      if ((same?.quantity ?? quantity) > 100) {
        throw new BusinessError('INVALID_QUANTITY', 'A line can hold at most 100. The cart was not changed.');
      }
      const next = { constraints: fresh ? order : tighten(cart.constraints, order), restaurant, lines };
      rejectIfBlocked({ version: cart.version, ...next }, profile, dish.id);
      return cartView(await saveCart(tx, cart, next, now), profile);
    });
  });
}

const need = <T>(value: T | undefined, field: string, action: string): T => {
  if (value === undefined) throw new BusinessError('INVALID_INPUT', `${field} is required for ${action}.`);
  return value;
};

export async function editCart(ctx: CommerceContext, principal: Principal, input: EditInput): Promise<CartView> {
  const { request_id: requestId, ...payload } = input;
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const profile = await lockProfile(tx, principal);
    return once(tx, principal, requestId, { tool: 'edit_cart', ...payload }, now, async () => {
      const cart = await lockCart(tx, principal.userId, now);
      checkVersion(cart, input.cart_version);
      const lineFor = (dishId: string) => {
        const index = cart.lines.findIndex((line) => line.dish.id === dishId);
        if (index < 0) {
          throw new BusinessError('LINE_NOT_FOUND', 'That dish is not in the cart. Nothing was changed.', {
            next_action: 'Call view_cart to see the current lines.',
          });
        }
        return index;
      };
      const save = async (next: Omit<Proposed, 'version'>) =>
        cartView(await saveCart(tx, cart, next, now), profile);

      switch (input.action) {
        case 'revoke_preview': {
          await closePreviews(tx, cart.id, 'revoked');
          return cartView(cart, profile);
        }
        case 'clear':
          return save({ constraints: {}, restaurant: null, lines: [] });
        case 'remove': {
          // Removal is always allowed: it is the way out of a blocked cart.
          const index = lineFor(need(input.dish_id, 'dish_id', 'remove'));
          return save({ ...cart, lines: cart.lines.filter((_, i) => i !== index) });
        }
        case 'set_quantity': {
          const index = lineFor(need(input.dish_id, 'dish_id', 'set_quantity'));
          const quantity = need(input.quantity, 'quantity', 'set_quantity');
          const lines = cart.lines.map((line, i) => (i === index ? { ...line, quantity } : line));
          // Lowering a quantity is also a way out of a blocked cart, so it is allowed.
          if (quantity >= cart.lines[index]!.quantity) rejectIfBlocked({ ...cart, lines }, profile, cart.lines[index]!.dish.id);
          return save({ ...cart, lines });
        }
        case 'set_constraints': {
          const { order, line } = parseConstraints(need(input.constraints, 'constraints', 'set_constraints'));
          const lines = cart.lines.map((existing) => ({
            ...existing,
            limits: Object.keys(line).length ? line : existing.limits,
          }));
          const next = { constraints: order, restaurant: cart.restaurant, lines };
          rejectIfBlocked({ version: cart.version, ...next }, profile);
          return save(next);
        }
        case 'swap': {
          const index = lineFor(need(input.dish_id, 'dish_id', 'swap'));
          const { dish, restaurant } = await loadDish(tx, need(input.new_dish_id, 'new_dish_id', 'swap'));
          const old = cart.lines[index]!;
          if (dish.id === old.dish.id) throw new BusinessError('INVALID_INPUT', 'That dish is already in the cart.');
          if (cart.lines.some((line) => line.dish.id === dish.id)) {
            throw new BusinessError('INVALID_INPUT', 'The replacement is already another line. Change its quantity instead.');
          }
          if (cart.lines.length > 1 && restaurant.id !== cart.restaurant?.id) {
            throw new BusinessError(
              'RESTAURANT_CONFLICT',
              'The other items come from a different restaurant, so this swap cannot work. The cart was not changed.',
              { next_action: 'Pick a replacement from the same restaurant.' },
            );
          }
          const { order, line } = parseConstraints(input.constraints);
          const replacement: CartLineRow = {
            dish,
            quantity: input.quantity ?? old.quantity,
            // A stated spice range replaces the old one; otherwise the old one stands.
            limits: Object.keys(line).length ? line : old.limits,
          };
          const next = {
            constraints: tighten(cart.constraints, order),
            restaurant,
            lines: cart.lines.map((existing, i) => (i === index ? replacement : existing)),
          };
          rejectIfBlocked({ version: cart.version, ...next }, profile, dish.id);
          return save(next);
        }
      }
    });
  });
}
