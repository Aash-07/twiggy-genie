import { z } from 'zod';
import { AllergenSchema, CUISINES, DietSchema, PREFERENCES } from '@twiggy/contracts';
import { IntentSchema } from './intent.ts';

/**
 * Server-owned conversation state, saved after every turn. The model sees a
 * summary of it and can change none of it directly.
 */
const Limits = z.object({
  maxTotal: z.number().nullable(),
  maxTotalStrict: z.boolean(),
  maxMinutes: z.number().nullable(),
  diet: DietSchema.nullable(),
  allergens: z.array(AllergenSchema),
  words: z.array(z.string()),
});
export type Limits = z.infer<typeof Limits>;

const FoodRequest = z.object({
  mode: z.enum(['order', 'browse']),
  items: z.array(z.object({ dish: z.string(), quantity: z.number().nullable() })),
  quantity: z.number().nullable(),
  cuisine: z.enum(CUISINES).nullable(),
  restaurant: z.object({ id: z.string(), name: z.string() }).nullable(),
  minSpice: z.number().nullable(),
  maxSpice: z.number().nullable(),
  preferences: z.array(z.enum(PREFERENCES)),
  /** Preferences came from the clock, not from the user. */
  timed: z.boolean(),
  /** They asked for non-veg food, which a non-veg diet alone does not imply. */
  onlyNonveg: z.boolean(),
});
export type FoodRequest = z.infer<typeof FoodRequest>;

const Option = z.object({
  dish_id: z.string(),
  name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  quantity: z.number(),
});
export type SavedOption = z.infer<typeof Option>;

export const QUESTION_KINDS = [
  'what_food', 'which_quantity_of', 'which_line', 'which_restaurant', 'which_option', 'which_allergen',
  'untracked_allergen', 'replace_cart', 'no_match', 'which_order',
] as const;
const Question = z.object({
  kind: z.enum(QUESTION_KINDS),
  text: z.string(),
  /** The request this question interrupted, resumed once it is answered. */
  held: IntentSchema.nullable(),
  term: z.string().nullable(),
  dish: Option.nullable(),
});
export type PendingQuestion = z.infer<typeof Question>;

const Checkout = z.object({
  previewId: z.string(),
  stage: z.union([z.literal(1), z.literal(2)]),
  approvals: z.union([z.literal(1), z.literal(2)]),
  total: z.number(),
  issuedAt: z.string(),
  expiresAt: z.string(),
});

export const StateSchema = z.object({
  v: z.literal(1),
  /** Language of the last message that had one, used for replies to button presses. */
  locale: z.enum(['en', 'hi']),
  limits: Limits,
  request: FoodRequest.nullable(),
  options: z.array(Option),
  /** Last known cart lines. Used to understand words, never as facts in a reply. */
  cart: z.array(z.object({ dish_id: z.string(), name: z.string(), spice: z.number() })),
  /** The cart line the user last pointed at by name. */
  referent: z.string().nullable(),
  question: Question.nullable(),
  checkout: Checkout.nullable(),
  /** Untracked ingredients the user already agreed to go ahead without checking. */
  acknowledged: z.array(z.string()),
  lastOrderId: z.string().nullable(),
  cartVersion: z.number().nullable(),
});
export type State = z.infer<typeof StateSchema>;

export const noLimits = (): Limits => ({
  maxTotal: null,
  maxTotalStrict: false,
  maxMinutes: null,
  diet: null,
  allergens: [],
  words: [],
});

export const initialState = (): State => ({
  v: 1,
  locale: 'en',
  limits: noLimits(),
  request: null,
  options: [],
  cart: [],
  referent: null,
  question: null,
  checkout: null,
  acknowledged: [],
  lastOrderId: null,
  cartVersion: null,
});

export function loadState(raw: unknown): State {
  const parsed = StateSchema.safeParse(raw);
  return parsed.success ? parsed.data : initialState();
}
