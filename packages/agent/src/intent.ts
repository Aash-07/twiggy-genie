import { z } from 'zod';
import { CUISINES, DIETS, PREFERENCES } from '@twiggy/contracts';

export const GOALS = [
  'order',
  'browse',
  'choose_option',
  'set_quantity',
  'add_more',
  'swap',
  'remove',
  'clear_cart',
  'view_cart',
  'checkout',
  'track_order',
  'cancel_order',
  'usual',
  'refine',
  'change_budget',
  'question',
  'chat',
  'agree',
  'decline',
] as const;
export type Goal = (typeof GOALS)[number];

export const SPICE_WORDS = ['spicy', 'medium', 'mild', 'less', 'more'] as const;
export type SpiceWord = (typeof SPICE_WORDS)[number];

/** What one message says. No field here can place an order or name a dish ID. */
export const IntentSchema = z.object({
  goal: z.enum(GOALS),
  items: z
    .array(z.object({ dish: z.string().max(80), quantity: z.number().int().min(1).max(100).nullable() }))
    .max(4)
    .describe('Dishes the user named, in their words. Empty if none was named.'),
  cuisine: z.enum(CUISINES).nullable(),
  restaurant: z.string().max(80).nullable().describe('Restaurant name exactly as the user wrote it.'),
  target: z.string().max(80).nullable().describe('Which cart item an edit refers to, in the user\'s words.'),
  option_number: z.number().int().min(1).max(10).nullable().describe('"the second one" is 2.'),
  quantity: z.number().int().min(1).max(100).nullable().describe('New quantity for the cart item, or people to feed.'),
  spice: z.enum(SPICE_WORDS).nullable(),
  cheaper: z.boolean(),
  diet: z.enum(DIETS).nullable().describe('Only if this message states a diet.'),
  avoid: z.array(z.string().max(40)).max(10).describe('Ingredients the user refuses or is allergic to, in their words.'),
  max_total: z.number().positive().max(1_000_000).nullable().describe('Spending cap in rupees.'),
  max_total_strict: z.boolean().describe('true for "under" or "below", false for "up to" or "max".'),
  max_minutes: z.number().int().positive().max(600).nullable(),
  preferences: z.array(z.enum(PREFERENCES)).max(3),
  additional: z.boolean().describe('true if they want this as well as what is in the cart.'),
  instead: z.boolean().describe('true if they want this instead of what is in the cart.'),
  you_choose: z.boolean().describe('true if they leave the choice to you.'),
});
export type Intent = z.infer<typeof IntentSchema>;

export const emptyIntent = (goal: Goal): Intent => ({
  goal,
  items: [],
  cuisine: null,
  restaurant: null,
  target: null,
  option_number: null,
  quantity: null,
  spice: null,
  cheaper: false,
  diet: null,
  avoid: [],
  max_total: null,
  max_total_strict: false,
  max_minutes: null,
  preferences: [],
  additional: false,
  instead: false,
  you_choose: false,
});
