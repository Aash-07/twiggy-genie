import { z } from 'zod';
import { BlockerSchema, ErrorBodySchema } from './errors.ts';
import {
  ALLERGENS,
  AllergenSchema,
  CITIES,
  CUISINES,
  DIETS,
  DietSchema,
  OrderStatusSchema,
  PREFERENCES,
  VegTypeSchema,
} from './vocabulary.ts';

const rupees = (text: string) => z.number().nonnegative().describe(`${text} In rupees (INR).`);
const positiveRupees = (text: string) =>
  z.number().positive().max(1_000_000).describe(`${text} In rupees (INR).`);
const spice = (text: string) => z.int().min(0).max(5).describe(`${text} Integer 0 (none) to 5 (hottest).`);

const allergenList = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .describe(
    `Allergens to exclude in addition to the profile. Supported: ${ALLERGENS.join(', ')}. ` +
      'Common names such as "peanuts" or "milk" are normalised. Unknown or ambiguous names are rejected, never ignored.',
  );
const excludeTerms = z
  .array(z.string().trim().min(2).max(40))
  .max(10)
  .describe('Words that must not appear in the dish name, for example "paneer". Checks listed names only.');

export const RequestConstraintsSchema = z.strictObject({
  diet: z
    .string()
    .max(20)
    .optional()
    .describe(`Stricter diet for this order: ${DIETS.join(', ')}. Can only narrow the profile diet.`),
  veg_only: z.boolean().optional().describe('Shorthand for a veg-only order.'),
  exclude_allergens: allergenList.optional(),
  exclude_terms: excludeTerms.optional(),
  max_total: positiveRupees('Cap on the whole cart total, including quantities.').optional(),
  max_total_exclusive: z
    .boolean()
    .optional()
    .describe('true means strictly below max_total ("under ₹300"). false or absent means up to and including it.'),
  max_eta_minutes: z.int().positive().max(600).optional().describe('Longest acceptable delivery time in minutes.'),
  min_spice: spice('Lowest acceptable spice level for this dish.').optional(),
  max_spice: spice('Highest acceptable spice level for this dish.').optional(),
});
export type RequestConstraintsInput = z.infer<typeof RequestConstraintsSchema>;

const dishFilters = {
  veg_only: z.boolean().optional().describe('Only veg dishes. Can only narrow the profile diet.'),
  diet: z.string().max(20).optional().describe(`Stricter diet: ${DIETS.join(', ')}. Can only narrow the profile diet.`),
  exclude_allergens: allergenList.optional(),
  exclude_terms: excludeTerms.optional(),
  max_price: positiveRupees('Cap on the price of one dish.').optional(),
  max_price_exclusive: z.boolean().optional().describe('true means strictly below max_price.'),
  max_total: positiveRupees('Cap on price × quantity.').optional(),
  max_total_exclusive: z.boolean().optional().describe('true means strictly below max_total.'),
  quantity: z.int().min(1).max(100).optional().describe('Quantity used for max_total and budget checks. Default 1.'),
  max_eta_minutes: z.int().positive().max(600).optional().describe('Longest acceptable delivery time in minutes.'),
  min_spice: spice('Lowest acceptable spice level.').optional(),
  max_spice: spice('Highest acceptable spice level.').optional(),
};

const uuid = z.uuid();
const cartVersion = z
  .int()
  .positive()
  .optional()
  .describe('Expected cart version from the last cart response. A mismatch is rejected with VERSION_CONFLICT.');
const requestId = z
  .string()
  .min(8)
  .max(100)
  .optional()
  .describe('Idempotency key. Repeating the same call with the same key returns the first result.');
const quantity = z.int().min(1).max(100);

/* ---------- inputs ---------- */

export const SearchRestaurantsInput = z.strictObject({
  query: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe('Dish, cuisine or restaurant name, for example "masala dosa" or "Sweet Corner 85".'),
  city: z.string().max(40).optional().describe(`Must match the delivery city. One of ${CITIES.join(', ')}.`),
  cuisine: z.string().max(40).optional().describe(`One of ${CUISINES.join(', ')}.`),
  ...dishFilters,
  min_rating: z.number().min(0).max(5).optional().describe('Lowest acceptable dish rating, 0 to 5.'),
  preferences: z
    .array(z.enum(PREFERENCES))
    .max(3)
    .optional()
    .describe('Soft ranking hints based on dish type. They never filter and carry no nutrition claim.'),
  limit: z.int().min(1).max(20).optional().describe('Restaurants per page. Default 10.'),
  dishes_per_restaurant: z.int().min(1).max(25).optional().describe('Matching dishes shown per restaurant. Default 5.'),
  cursor: z.string().max(200).optional().describe('next_cursor from the previous page. Use with the same filters.'),
});

export const GetMenuInput = z.strictObject({
  restaurant_id: z.string().max(20).describe('Restaurant ID such as "R001".'),
  ...dishFilters,
});

export const AddToCartInput = z.strictObject({
  dish_id: z.string().max(20).describe('Dish ID such as "D0001". Restaurant and price always come from the database.'),
  quantity: quantity.optional().describe('Whole number from 1 to 100. Default 1. Adds to any quantity already in the cart.'),
  constraints: RequestConstraintsSchema.optional().describe(
    'Limits the user stated for this order. Stored with the cart and enforced on every later step.',
  ),
  replace_cart: z
    .boolean()
    .optional()
    .describe(
      'True empties the cart and starts again with this dish, in one step. Only set it after the user agreed to drop what is in the cart.',
    ),
  cart_version: cartVersion,
  request_id: requestId,
});

export const ViewCartInput = z.strictObject({});

export const EDIT_CART_ACTIONS = [
  'set_quantity',
  'remove',
  'clear',
  'swap',
  'set_constraints',
  'revoke_preview',
] as const;

export const EditCartInput = z.strictObject({
  action: z
    .enum(EDIT_CART_ACTIONS)
    .describe(
      'set_quantity needs dish_id and quantity. remove needs dish_id. swap needs dish_id and new_dish_id. ' +
        'set_constraints replaces the stated order limits (the profile still applies). clear and revoke_preview need nothing else.',
    ),
  dish_id: z.string().max(20).optional().describe('The cart line to change.'),
  new_dish_id: z.string().max(20).optional().describe('Replacement dish for swap, from the same restaurant unless it is the only line.'),
  quantity: quantity.optional().describe('New quantity for set_quantity, or for the swapped-in dish. Swap keeps the old quantity by default.'),
  constraints: RequestConstraintsSchema.optional().describe('For swap: limits for the new dish. For set_constraints: the full new set.'),
  cart_version: cartVersion,
  request_id: requestId,
});

export const PreviewOrderInput = z.strictObject({
  previous_confirmation_id: z
    .string()
    .max(200)
    .optional()
    .describe('Only for totals above ₹2,000: the first confirmation_id, after place_order asked for a second approval.'),
});

export const PlaceOrderInput = z.strictObject({
  confirmation_id: z
    .string()
    .min(1)
    .max(200)
    .describe('From preview_order. Call only after the user approved that exact preview.'),
});

const orderId = z.string().min(1).max(40).describe('Order ID returned by place_order.');
export const TrackOrderInput = z.strictObject({ order_id: orderId });
export const CancelOrderInput = z.strictObject({ order_id: orderId });
export const OrderHistoryInput = z.strictObject({
  limit: z.int().min(1).max(10).optional().describe('Number of dishes to return. Default 5.'),
});

/* ---------- outputs ---------- */

export const DishFactsSchema = z.strictObject({
  dish_id: z.string(),
  name: z.string(),
  restaurant_id: z.string(),
  price: rupees('Price of one.'),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.int().min(0).max(5),
  allergens: z.array(AllergenSchema).describe('Allergens listed in the dataset. An empty list is not a kitchen-safety guarantee.'),
  rating: z.number(),
  prep_minutes: z.int(),
  travel_minutes: z.int(),
  eta_minutes: z.int().describe('prep_minutes + travel_minutes. An estimate.'),
});
export type DishFacts = z.infer<typeof DishFactsSchema>;

export const RankedDishSchema = z.strictObject({
  ...DishFactsSchema.shape,
  rank: z.int().positive().describe('Position across the whole result, 1 is best.'),
});
export type RankedDish = z.infer<typeof RankedDishSchema>;

const restaurantFacts = {
  restaurant_id: z.string(),
  name: z.string(),
  city: z.enum(CITIES),
  cuisine: z.string(),
  rating: z.number(),
  is_open: z.boolean().describe('Snapshot used for ordering. open_hours is metadata only.'),
  open_hours: z.string(),
  price_band: z.int(),
  distance_km: z.number(),
  travel_minutes: z.int(),
};

export const ConstraintsViewSchema = z.strictObject({
  diet: DietSchema.describe('Profile diet, always enforced.'),
  stricter_diets: z.array(DietSchema),
  exclude_allergens: z.array(AllergenSchema).describe('Profile and request exclusions combined.'),
  exclude_terms: z.array(z.string()),
  budget: rupees('Profile budget, the default spending limit.'),
  max_total: rupees('Request cap.').nullable(),
  max_total_exclusive: z.boolean(),
  max_eta_minutes: z.int().nullable(),
});
export type ConstraintsView = z.infer<typeof ConstraintsViewSchema>;

export const SearchRestaurantsOutput = z.strictObject({
  city: z.enum(CITIES),
  currency: z.literal('INR'),
  matched_on: z
    .enum(['all', 'dish', 'cuisine', 'restaurant', 'restaurant_partial', 'none'])
    .describe('What the query matched. "none" means nothing in the delivery city has that name.'),
  ignored_terms: z.array(z.string()).describe('Words in the query that carry no name and were not used.'),
  applied: ConstraintsViewSchema,
  total_restaurants: z.int(),
  total_dishes: z.int(),
  restaurants: z.array(
    z.strictObject({
      ...restaurantFacts,
      matching_dish_count: z.int(),
      dishes: z.array(RankedDishSchema),
    }),
  ),
  excluded: z
    .strictObject({
      considered: z.int().describe('Dishes matching the name and cuisine in this city, before limits.'),
      failed: z.record(z.string(), z.int()).describe('Dishes failing each rule. One dish can fail several.'),
      only_failed: z.record(z.string(), z.int()).describe('Dishes that would qualify if this one rule were different.'),
      allergens: z.record(z.string(), z.int()).describe('For allergen failures, dishes listing each excluded allergen.'),
    })
    .describe('Why other dishes were left out.'),
  near_matches: z
    .array(z.strictObject({ ...DishFactsSchema.shape, restaurant_name: z.string() }))
    .describe(
      'Given only when nothing qualified: eligible dishes sharing part of the name or the cuisine. These are alternatives, not the requested dish.',
    ),
  next_cursor: z.string().nullable(),
});
export type SearchRestaurantsResult = z.infer<typeof SearchRestaurantsOutput>;

export const GetMenuOutput = z.strictObject({
  currency: z.literal('INR'),
  restaurant: z.strictObject({
    ...restaurantFacts,
    accepts_orders: z.boolean(),
  }),
  applied: ConstraintsViewSchema,
  eligible_count: z.int(),
  dishes: z.array(
    z.strictObject({
      ...DishFactsSchema.shape,
      eligible: z.boolean().describe('false means it cannot be added to the cart. See blocked_reasons.'),
      blocked_reasons: z.array(BlockerSchema),
    }),
  ),
  notice: z.string(),
});
export type GetMenuResult = z.infer<typeof GetMenuOutput>;

export const CartLineSchema = z.strictObject({
  ...DishFactsSchema.shape,
  quantity: z.int().positive(),
  line_total: rupees('price × quantity.'),
});
export type CartLine = z.infer<typeof CartLineSchema>;

export const CartOutput = z.strictObject({
  cart_version: z.int(),
  currency: z.literal('INR'),
  restaurant: z
    .strictObject({ restaurant_id: z.string(), name: z.string(), is_open: z.boolean() })
    .nullable(),
  lines: z.array(CartLineSchema),
  item_count: z.int(),
  subtotal: rupees('Sum of line totals.'),
  delivery_fee: rupees('Always 0. The dataset has no fees.'),
  taxes: rupees('Always 0. The dataset has no taxes.'),
  total: rupees('Amount payable.'),
  spending_limit: rupees('Tightest of the profile budget and the request cap.'),
  spending_limit_exclusive: z.boolean(),
  spending_limit_source: z.enum(['profile_budget', 'request_cap']),
  prep_minutes: z.int(),
  travel_minutes: z.int(),
  eta_minutes: z.int().describe('Longest prep plus one trip. 0 for an empty cart.'),
  constraints: ConstraintsViewSchema,
  blockers: z.array(BlockerSchema).describe('Reasons the cart cannot be ordered right now.'),
  replayed: z.boolean().optional().describe('true when request_id matched an earlier call.'),
});
export type CartView = z.infer<typeof CartOutput>;

const DestinationSchema = z.strictObject({
  city: z.enum(CITIES),
  masked_address: z.string(),
  coordinates_are_estimated: z.boolean(),
});

export const PreviewOrderOutput = z.strictObject({
  confirmation_id: z.string().describe('Single use. Pass to place_order only after the user approves this summary.'),
  expires_at: z.iso.datetime(),
  stage: z.union([z.literal(1), z.literal(2)]),
  approvals_required: z.union([z.literal(1), z.literal(2)]).describe('2 when the total is above ₹2,000.'),
  preview_id: uuid.describe('Public handle for display. It cannot place an order.'),
  cart_version: z.int(),
  currency: z.literal('INR'),
  restaurant: z.strictObject({ restaurant_id: z.string(), name: z.string() }),
  lines: z.array(CartLineSchema),
  subtotal: rupees('Sum of line totals.'),
  delivery_fee: rupees('Always 0.'),
  taxes: rupees('Always 0.'),
  total: rupees('Amount payable.'),
  spending_limit: rupees('Tightest limit applied.'),
  prep_minutes: z.int(),
  travel_minutes: z.int(),
  eta_minutes: z.int(),
  destination: DestinationSchema,
  instructions: z.string(),
});
export type PreviewResult = z.infer<typeof PreviewOrderOutput>;

export const OrderEventSchema = z.strictObject({
  event_id: z.int(),
  status: OrderStatusSchema,
  at: z.iso.datetime(),
});
export type OrderEventView = z.infer<typeof OrderEventSchema>;

export const OrderOutput = z.strictObject({
  order_id: z.string(),
  status: OrderStatusSchema,
  currency: z.literal('INR'),
  restaurant: z.strictObject({ restaurant_id: z.string(), name: z.string() }),
  lines: z.array(
    z.strictObject({
      dish_id: z.string(),
      name: z.string(),
      quantity: z.int(),
      price: rupees('Price of one when ordered.'),
      line_total: rupees('price × quantity.'),
    }),
  ),
  total: rupees('Amount charged in the simulation.'),
  destination: DestinationSchema,
  quoted_eta_minutes: z.int().describe('Delivery estimate quoted at checkout, in ordinary minutes.'),
  placed_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  can_cancel: z.boolean(),
  timeline: z.array(OrderEventSchema),
  simulation: z
    .strictObject({
      accelerated: z.boolean(),
      seconds_per_quoted_minute: z.number(),
      expected_delivery_at: z.iso.datetime().nullable(),
    })
    .describe('This is a simulated delivery that may run faster than the quoted minutes.'),
});
export type OrderView = z.infer<typeof OrderOutput>;

export const PlaceOrderOutput = z.strictObject({
  status: z.enum(['PLACED', 'SECOND_CONFIRMATION_REQUIRED']),
  order_id: z.string().nullable().describe('null until an order exists.'),
  order: OrderOutput.nullable(),
  challenge: z
    .strictObject({
      total: rupees('Amount needing a second approval.'),
      threshold: rupees('Totals above this need two approvals.'),
      expires_at: z.iso.datetime(),
      next_step: z.string(),
    })
    .nullable(),
});
export type PlaceOrderResult = z.infer<typeof PlaceOrderOutput>;

export const OrderHistoryOutput = z.strictObject({
  delivered_orders: z.int(),
  recent_orders: z
    .array(
      z.strictObject({
        order_id: z.string(),
        status: OrderStatusSchema,
        restaurant_name: z.string(),
        total: rupees('Order total.'),
        placed_at: z.iso.datetime(),
      }),
    )
    .describe('Your three latest orders in any status, newest first.'),
  favourites: z.array(
    z.strictObject({
      dish_id: z.string(),
      name: z.string(),
      restaurant_id: z.string(),
      restaurant_name: z.string(),
      times_ordered: z.int(),
      last_ordered_at: z.iso.datetime(),
      current_price: rupees('Price today, rechecked against the catalogue.'),
      eligible_now: z.boolean(),
      blocked_reasons: z.array(BlockerSchema),
    }),
  ),
});
export type OrderHistoryResult = z.infer<typeof OrderHistoryOutput>;

/* ---------- registry ---------- */

export const TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
  'edit_cart',
  'get_order_history',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolContract {
  title: string;
  description: string;
  input: z.ZodObject;
  output: z.ZodObject;
  readOnly: boolean;
  destructive: boolean;
  idempotent: boolean;
}

export const TOOLS: Readonly<Record<ToolName, ToolContract>> = {
  search_restaurants: {
    title: 'Search restaurants and dishes',
    description:
      'Find open restaurants in the delivery city with dishes that satisfy every filter at once, plus the profile diet, allergens and budget. ' +
      'Prices are rupees, times are minutes. Page with next_cursor. ' +
      'Example: {"query":"dosa","min_spice":4,"max_total":300,"max_total_exclusive":true,"max_eta_minutes":30}',
    input: SearchRestaurantsInput,
    output: SearchRestaurantsOutput,
    readOnly: true,
    destructive: false,
    idempotent: true,
  },
  get_menu: {
    title: 'Get a restaurant menu',
    description:
      'List every dish at one restaurant with real dish IDs. Dishes this user cannot order are marked eligible=false with reasons. ' +
      'Example: {"restaurant_id":"R001"}',
    input: GetMenuInput,
    output: GetMenuOutput,
    readOnly: true,
    destructive: false,
    idempotent: true,
  },
  add_to_cart: {
    title: 'Add a dish to the cart',
    description:
      'Add a dish by ID. Rejected without changing the cart if it breaks the profile, the stated limits or the budget. ' +
      'One restaurant per cart. Example: {"dish_id":"D0001","quantity":1}',
    input: AddToCartInput,
    output: CartOutput,
    readOnly: false,
    destructive: false,
    idempotent: false,
  },
  view_cart: {
    title: 'View the cart',
    description: 'Current lines, total, delivery estimate, limits, version and any blockers. Example: {}',
    input: ViewCartInput,
    output: CartOutput,
    readOnly: true,
    destructive: false,
    idempotent: true,
  },
  edit_cart: {
    title: 'Edit the cart',
    description:
      'Set a quantity, remove a line, clear, swap one dish for another atomically, replace the order limits, or revoke a pending preview. ' +
      'A rejected edit leaves the cart unchanged. Example: {"action":"set_quantity","dish_id":"D0001","quantity":2}',
    input: EditCartInput,
    output: CartOutput,
    readOnly: false,
    destructive: true,
    idempotent: false,
  },
  preview_order: {
    title: 'Preview the order',
    description:
      'Recheck everything and return the exact summary with a single-use confirmation_id valid for five minutes. ' +
      'Show the summary to the user and wait for their approval before place_order. Creates no order. Example: {}',
    input: PreviewOrderInput,
    output: PreviewOrderOutput,
    readOnly: false,
    destructive: false,
    idempotent: false,
  },
  place_order: {
    title: 'Place the order',
    description:
      'Place the previewed order after explicit user approval. Above ₹2,000 the first call creates no order and returns SECOND_CONFIRMATION_REQUIRED: ' +
      'call preview_order with previous_confirmation_id, show the amount again, get a second approval, then call again with the new ID. ' +
      'Example: {"confirmation_id":"cnf_..."}',
    input: PlaceOrderInput,
    output: PlaceOrderOutput,
    readOnly: false,
    destructive: true,
    idempotent: true,
  },
  track_order: {
    title: 'Track an order',
    description: 'Status, timestamps and timeline of one of your orders. Example: {"order_id":"TG-..."}',
    input: TrackOrderInput,
    output: OrderOutput,
    readOnly: true,
    destructive: false,
    idempotent: true,
  },
  cancel_order: {
    title: 'Cancel an order',
    description: 'Cancel your order while it is PLACED or ACCEPTED. Example: {"order_id":"TG-..."}',
    input: CancelOrderInput,
    output: OrderOutput,
    readOnly: false,
    destructive: true,
    idempotent: true,
  },
  get_order_history: {
    title: 'Get usual dishes and recent orders',
    description:
      'Your delivered dishes ranked by how often and how recently you ordered them, rechecked against today\'s menu, plus your three latest orders. Read only. Example: {}',
    input: OrderHistoryInput,
    output: OrderHistoryOutput,
    readOnly: true,
    destructive: false,
    idempotent: true,
  },
};

type JsonSchema = Record<string, unknown>;

/**
 * The same schema in its most widely accepted spelling. Some clients turn tool
 * schemas into dialects where `type` is a single word and an empty schema is
 * an error, so nullable fields become `anyOf` and "anything" becomes `true`.
 */
function portable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(portable);
  if (typeof node !== 'object' || node === null) return node;
  const { type, description, ...rest } = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      key === 'additionalProperties' && typeof value === 'object' && Object.keys(value as object).length === 0 ? true : portable(value),
    ]),
  );
  const about = description === undefined ? {} : { description };
  if (!Array.isArray(type)) return { ...(type === undefined ? {} : { type }), ...about, ...rest };
  // Keywords such as `format` or `minimum` ignore null, so they can stay with the branch they describe.
  return { ...about, anyOf: type.map((one: string) => (one === 'null' ? { type: one } : { type: one, ...rest })) };
}

export const toolInputJsonSchema = (name: ToolName): JsonSchema =>
  portable(z.toJSONSchema(TOOLS[name].input, { io: 'input' })) as JsonSchema;

/**
 * Every tool returns either its result or `{ error }`. Both branches are
 * declared, because SDK clients validate structuredContent on errors too.
 */
export const toolOutputJsonSchema = (name: ToolName): JsonSchema => {
  const schema = z.toJSONSchema(TOOLS[name].output, { io: 'output' }) as JsonSchema & {
    properties: JsonSchema;
    required?: string[];
  };
  const { $schema, ...error } = z.toJSONSchema(ErrorBodySchema, { io: 'output' }) as JsonSchema;
  void $schema;
  const { required = [], ...rest } = schema;
  return portable({
    ...rest,
    properties: { ...schema.properties, error },
    anyOf: [{ required }, { required: ['error'] }],
  }) as JsonSchema;
};
