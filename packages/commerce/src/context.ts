import { EventEmitter } from 'node:events';
import { and, eq } from 'drizzle-orm';
import { BusinessError, type OrderView } from '@twiggy/contracts';
import type { Db, Executor, Tx } from './db.ts';
import type { DishRow, Profile, RestaurantRow } from './policy.ts';
import { dishes, profiles, restaurants } from './schema.ts';

/** Who is asking. Built only from a verified session or token, never from input. */
export interface Principal {
  userId: string;
}

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export interface OrderUpdate {
  userId: string;
  eventId: number;
  order: OrderView;
}

export class OrderBus {
  readonly #emitter = new EventEmitter().setMaxListeners(0);
  publish(update: OrderUpdate): void {
    this.#emitter.emit(update.userId, update);
  }
  /** Subscriptions are keyed by owner, so one user can never receive another's events. */
  subscribe(userId: string, listener: (update: OrderUpdate) => void): () => void {
    this.#emitter.on(userId, listener);
    return () => this.#emitter.off(userId, listener);
  }
}

export interface CommerceContext {
  db: Db;
  clock: Clock;
  bus: OrderBus;
  /** Real seconds that stand for one quoted delivery minute. */
  secondsPerMinute: number;
}

const profileColumns = {
  userId: profiles.userId,
  diet: profiles.diet,
  allergens: profiles.allergens,
  city: profiles.city,
  lat: profiles.lat,
  lng: profiles.lng,
  budgetPaise: profiles.budgetPaise,
  version: profiles.version,
  addressLine: profiles.addressLine,
  coordinatesEstimated: profiles.coordinatesEstimated,
};
export type FullProfile = Profile & { addressLine: string; coordinatesEstimated: boolean };

export async function loadProfile(db: Executor, principal: Principal): Promise<FullProfile> {
  const [row] = await db.select(profileColumns).from(profiles).where(eq(profiles.userId, principal.userId));
  if (!row) throw new BusinessError('UNAUTHENTICATED', 'This account no longer exists.');
  return row;
}

/**
 * Every write takes this row lock first, then cart, then preview, then order.
 * One fixed order means two requests from the same user queue instead of deadlocking.
 */
export async function lockProfile(tx: Tx, principal: Principal): Promise<FullProfile> {
  const [row] = await tx.select(profileColumns).from(profiles).where(eq(profiles.userId, principal.userId)).for('update');
  if (!row) throw new BusinessError('UNAUTHENTICATED', 'This account no longer exists.');
  return row;
}

/** `description` is deliberately absent: it is untrusted and has no consumer. */
export const restaurantColumns = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
  cuisine: restaurants.cuisine,
  lat: restaurants.lat,
  lng: restaurants.lng,
  rating: restaurants.rating,
  openHours: restaurants.openHours,
  isOpen: restaurants.isOpen,
  priceBand: restaurants.priceBand,
};

export async function loadRestaurant(db: Executor, id: string): Promise<RestaurantRow> {
  const [row] = await db.select(restaurantColumns).from(restaurants).where(eq(restaurants.id, id));
  if (!row) {
    throw new BusinessError('RESTAURANT_NOT_FOUND', 'No restaurant has that ID.', {
      next_action: 'Use search_restaurants to get real restaurant IDs.',
    });
  }
  return row;
}

export async function loadDish(db: Executor, id: string): Promise<{ dish: DishRow; restaurant: RestaurantRow }> {
  const [row] = await db
    .select({ dish: dishes, restaurant: restaurantColumns })
    .from(dishes)
    .innerJoin(restaurants, and(eq(dishes.restaurantId, restaurants.id)))
    .where(eq(dishes.id, id));
  if (!row) {
    throw new BusinessError('DISH_NOT_FOUND', 'No dish has that ID.', {
      next_action: 'Use search_restaurants or get_menu to get real dish IDs.',
    });
  }
  return row;
}
