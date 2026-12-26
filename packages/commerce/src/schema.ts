import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Allergen, ChatEvent, City, Diet, OrderStatus, VegType } from '@twiggy/contracts';
import type { LineLimits, StoredConstraints } from './policy.ts';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/* ---------- identity ---------- */

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').unique(),
  passwordHash: text('password_hash'),
  name: text('name').notNull(),
  kind: text('kind').$type<'registered' | 'guest' | 'eval'>().notNull(),
  createdAt: at('created_at').notNull(),
});

export const profiles = pgTable(
  'profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    diet: text('diet').$type<Diet>().notNull(),
    allergens: text('allergens').array().$type<Allergen[]>().notNull(),
    city: text('city').$type<City>().notNull(),
    addressLine: text('address_line').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    coordinatesEstimated: boolean('coordinates_estimated').notNull(),
    budgetPaise: integer('budget_paise').notNull(),
    /** Bumped by every profile or address change. Previews are bound to it. */
    version: integer('version').notNull().default(1),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [
    check('profiles_diet', sql`${t.diet} in (${inList(['veg', 'jain', 'eggetarian', 'nonveg'])})`),
    check('profiles_budget', sql`${t.budgetPaise} > 0`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenDigest: text('token_digest').notNull().unique(),
    createdAt: at('created_at').notNull(),
    expiresAt: at('expires_at').notNull(),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenDigest: text('token_digest').notNull().unique(),
    kind: text('kind').$type<'eval' | 'personal' | 'agent'>().notNull(),
    label: text('label').notNull(),
    hint: text('hint').notNull(),
    createdAt: at('created_at').notNull(),
    expiresAt: at('expires_at').notNull(),
    revokedAt: at('revoked_at'),
  },
  (t) => [index('api_tokens_user').on(t.userId)],
);

/* ---------- catalogue ---------- */

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').$type<City>().notNull(),
    cuisine: text('cuisine').notNull(),
    /** Untrusted restaurant-authored text. Stored for fidelity, never sent to a model or client. */
    description: text('description').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: real('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(),
  },
  (t) => [index('restaurants_city').on(t.city, t.cuisine)],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    vegType: text('veg_type').$type<VegType>().notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: text('allergens').array().$type<Allergen[]>().notNull(),
    pricePaise: integer('price_paise').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: real('rating').notNull(),
  },
  (t) => [
    index('dishes_restaurant').on(t.restaurantId),
    check('dishes_spice', sql`${t.spiceLevel} between 0 and 5`),
    check('dishes_price', sql`${t.pricePaise} > 0`),
    check('dishes_veg', sql`${t.vegType} in (${inList(['veg', 'egg', 'nonveg'])})`),
  ],
);

/* ---------- cart and checkout ---------- */

export const carts = pgTable(
  'carts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** One active cart per user. */
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').references(() => restaurants.id),
    version: integer('version').notNull().default(1),
    constraints: jsonb('constraints').$type<StoredConstraints>().notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [check('carts_version', sql`${t.version} > 0`)],
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
    limits: jsonb('limits').$type<LineLimits>().notNull(),
    position: bigserial('position', { mode: 'number' }).notNull(),
  },
  (t) => [
    uniqueIndex('cart_items_dish').on(t.cartId, t.dishId),
    check('cart_items_quantity', sql`${t.quantity} between 1 and 100`),
  ],
);

/** An open invitation to add dishes to one cart. Checkout is never part of it. */
export const groupLinks = pgTable('group_links', {
  /** At most one link per cart. */
  cartId: uuid('cart_id')
    .primaryKey()
    .references(() => carts.id, { onDelete: 'cascade' }),
  /** Named in the signed code. A new link gets a new ID, so an old code stops working. */
  id: uuid('id').notNull().unique().defaultRandom(),
  createdAt: at('created_at').notNull(),
  expiresAt: at('expires_at').notNull(),
});

/** Which part of a cart line a friend asked for. It outlives the link, so their food rules still count at checkout. */
export const groupPicks = pgTable(
  'group_picks',
  {
    position: bigserial('position', { mode: 'number' }).primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    /** Typed by the friend. Shown to the host as plain text and never sent to a model. */
    name: text('name').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    uniqueIndex('group_picks_once').on(t.cartId, t.userId, t.dishId),
    check('group_picks_quantity', sql`${t.quantity} between 1 and 100`),
  ],
);

/** Results of writes that carried a request_id, so retries cannot repeat them. */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    fingerprint: text('fingerprint').notNull(),
    response: jsonb('response').$type<unknown>().notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [uniqueIndex('idempotency_owner').on(t.userId, t.requestId)],
);

export type PreviewStatus = 'active' | 'approved_first' | 'consumed' | 'superseded' | 'revoked';

export const previews = pgTable(
  'previews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** SHA-256 of the confirmation_id. The raw value is returned once and not stored here. */
    tokenDigest: text('token_digest').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    cartVersion: integer('cart_version').notNull(),
    profileVersion: integer('profile_version').notNull(),
    /** Hash over lines, prices, total, ETA, destination and limits. */
    snapshotHash: text('snapshot_hash').notNull(),
    totalPaise: integer('total_paise').notNull(),
    stage: integer('stage').notNull(),
    previousPreviewId: uuid('previous_preview_id'),
    status: text('status').$type<PreviewStatus>().notNull(),
    orderId: text('order_id'),
    createdAt: at('created_at').notNull(),
    expiresAt: at('expires_at').notNull(),
    consumedAt: at('consumed_at'),
  },
  (t) => [
    uniqueIndex('previews_one_active').on(t.cartId).where(sql`${t.status} = 'active'`),
    index('previews_user').on(t.userId),
    check('previews_stage', sql`${t.stage} in (1, 2)`),
    check('previews_link', sql`(${t.stage} = 1) = (${t.previousPreviewId} is null)`),
  ],
);

/* ---------- orders ---------- */

export interface ScheduleStep {
  status: OrderStatus;
  at: string;
}

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** A preview can produce at most one order. */
    previewId: uuid('preview_id')
      .notNull()
      .unique()
      .references(() => previews.id),
    restaurantId: text('restaurant_id').notNull(),
    restaurantName: text('restaurant_name').notNull(),
    status: text('status').$type<OrderStatus>().notNull(),
    totalPaise: integer('total_paise').notNull(),
    city: text('city').$type<City>().notNull(),
    addressLine: text('address_line').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    coordinatesEstimated: boolean('coordinates_estimated').notNull(),
    quotedEtaMinutes: integer('quoted_eta_minutes').notNull(),
    secondsPerMinute: real('seconds_per_minute').notNull(),
    schedule: jsonb('schedule').$type<ScheduleStep[]>().notNull(),
    nextStepAt: at('next_step_at'),
    placedAt: at('placed_at').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [
    index('orders_user').on(t.userId, t.placedAt),
    index('orders_due').on(t.nextStepAt).where(sql`${t.nextStepAt} is not null`),
    check(
      'orders_status',
      sql`${t.status} in (${inList(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'])})`,
    ),
  ],
);

export const orderLines = pgTable(
  'order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    dishId: text('dish_id').notNull(),
    name: text('name').notNull(),
    quantity: integer('quantity').notNull(),
    pricePaise: integer('price_paise').notNull(),
  },
  (t) => [uniqueIndex('order_lines_position').on(t.orderId, t.position), check('order_lines_quantity', sql`${t.quantity} > 0`)],
);

export const orderEvents = pgTable(
  'order_events',
  {
    /** Also the SSE event ID, so a reconnecting client can resume. */
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    status: text('status').$type<OrderStatus>().notNull(),
    at: at('at').notNull(),
  },
  (t) => [uniqueIndex('order_events_once').on(t.orderId, t.status), index('order_events_user').on(t.userId, t.id)],
);

/* ---------- conversations ---------- */

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Server-owned agent state. Never sent to the browser. */
    state: jsonb('state').$type<unknown>().notNull(),
    /** Encrypted confirmation_id. Kept out of `state` so it cannot reach a prompt. */
    sealedConfirmation: text('sealed_confirmation'),
    createdAt: at('created_at').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [index('conversations_user').on(t.userId, t.updatedAt)],
);

export const turns = pgTable(
  'turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    clientTurnId: uuid('client_turn_id').notNull(),
    userText: text('user_text').notNull(),
    status: text('status').$type<'running' | 'complete' | 'failed'>().notNull(),
    events: jsonb('events').$type<ChatEvent[]>().notNull(),
    createdAt: at('created_at').notNull(),
    finishedAt: at('finished_at'),
  },
  (t) => [
    uniqueIndex('turns_client_id').on(t.conversationId, t.clientTurnId),
    index('turns_order').on(t.conversationId, t.createdAt),
  ],
);
