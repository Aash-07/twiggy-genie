import { z } from 'zod';
import { AllergenSchema, CitySchema, DietSchema, type Allergen, type VegType } from './vocabulary.ts';

const allergens = z.array(z.string().trim().min(1).max(40)).max(20);
const budget = z.number().positive().max(100_000);
const coordinate = (limit: number) => z.number().min(-limit).max(limit);

/**
 * Extra fields are allowed, so a caller can post a whole dataset profile. The
 * exception is one that looks like an allergy or a diet under another name:
 * dropping it silently would create a user without that protection.
 */
export const EvalTokenRequest = z
  .looseObject({
    diet: z.string().max(20).default('veg'),
    allergens: allergens.default([]),
    city: z.string().max(40),
    budget: budget.nullish(),
    lat: coordinate(90).optional(),
    lng: coordinate(180).optional(),
  })
  .superRefine((value, ctx) => {
    for (const key of Object.keys(value)) {
      if (key === 'diet' || key === 'allergens' || !/allerg|intoleran|avoid|diet/i.test(key)) continue;
      ctx.addIssue({ code: 'custom', path: [key], message: `Unknown field. Use "${/diet/i.test(key) ? 'diet' : 'allergens'}" instead` });
    }
  });

export const AddressSchema = z.strictObject({
  line: z.string().trim().min(3).max(200),
  city: CitySchema,
  lat: coordinate(90).nullable().optional(),
  lng: coordinate(180).nullable().optional(),
});

export const SignupRequest = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(10).max(200),
  name: z.string().trim().min(1).max(80),
  address: AddressSchema,
  diet: DietSchema,
  allergens: z.array(AllergenSchema).max(7),
  budget,
});
/** The same choices as an account, without one. Diet and allergens are never assumed. */
export const GuestRequest = SignupRequest.omit({ email: true, password: true, name: true });
export const KeepGuestRequest = SignupRequest.pick({ email: true, password: true, name: true });
export const LoginRequest = z.strictObject({ email: z.email().max(254), password: z.string().min(1).max(200) });

export const ProfileUpdate = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    address: AddressSchema,
    diet: DietSchema,
    allergens: z.array(AllergenSchema).max(7),
    budget,
  })
  .partial();

export const ProfileView = z.strictObject({
  name: z.string(),
  /** null for guests and evaluation users. */
  email: z.string().nullable(),
  diet: DietSchema,
  allergens: z.array(AllergenSchema),
  budget: z.number(),
  address: z.strictObject({
    line: z.string(),
    city: CitySchema,
    lat: z.number(),
    lng: z.number(),
    coordinates_are_estimated: z.boolean(),
  }),
  version: z.int(),
});
export type ProfileView = z.infer<typeof ProfileView>;

export const CreateTokenRequest = z.strictObject({
  label: z.string().trim().min(1).max(60),
  expires_in_days: z.int().min(1).max(90).default(30),
});

/* ---------- a shared cart link ---------- */

/** Sets how many of one dish this friend wants. Sending the same thing twice changes nothing, so a retry is safe. */
export const GroupPickRequest = z.strictObject({
  dish_id: z.string().min(1).max(40),
  quantity: z.int().min(0).max(10),
  name: z.string().trim().min(1).max(40),
});

/** What the person who shared the cart sees. Shown only in their browser, because the names come from other people. */
export interface CartLinkView {
  /** null when nothing is shared, or the link has ended. */
  link: { code: string; expires_at: string } | null;
  picks: { dish_id: string; name: string; quantity: number }[];
}

/** What an invited friend sees. No address, budget, allergy or account of the host. */
export interface GroupView {
  host: string;
  restaurant: string;
  expires_at: string;
  lines: { name: string; quantity: number }[];
  yours: { dish_id: string; name: string; quantity: number; price: number; veg_type: VegType }[];
  /** Dishes that fit this friend's food rules, the host's food rules and what is left of the host's limit. */
  menu: { dish_id: string; name: string; price: number; veg_type: VegType; spice_level: number; allergens: Allergen[] }[];
}
