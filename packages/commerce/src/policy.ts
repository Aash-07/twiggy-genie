import {
  ALLERGEN_LABELS,
  BusinessError,
  DIET_LABELS,
  DIETS,
  type Allergen,
  type Blocker,
  type City,
  type ConstraintsView,
  type Diet,
  type RequestConstraintsInput,
  type VegType,
  formatRupees,
  resolveAllergen,
  resolveDiet,
  toPaise,
  toRupees,
} from '@twiggy/contracts';
import { safeName, tokens } from './text.ts';

/**
 * The one policy used by search, menu, cart, preview and placement, for both
 * the REST and MCP adapters. Pure functions, no I/O.
 */

export interface Profile {
  userId: string;
  diet: Diet;
  allergens: readonly Allergen[];
  city: City;
  lat: number;
  lng: number;
  budgetPaise: number;
  version: number;
}

export interface RestaurantRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface DishRow {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
}

/** Order-wide limits the user stated. The profile is always applied on top. */
export interface StoredConstraints {
  diets?: Diet[];
  excludeAllergens?: Allergen[];
  excludeTerms?: string[];
  maxTotalPaise?: number;
  maxTotalExclusive?: boolean;
  maxEtaMinutes?: number;
}

/** Limits that belong to one dish rather than the whole order. */
export interface LineLimits {
  minSpice?: number;
  maxSpice?: number;
}

export interface DishFilters extends LineLimits {
  maxPricePaise?: number;
  maxPriceExclusive?: boolean;
  minRating?: number;
}

/* ---------- distance and time ---------- */

const EARTH_RADIUS_KM = 6371;
const SPEED_KMH = 20;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const travelMinutes = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number =>
  Math.ceil((distanceKm(a, b) * 60) / SPEED_KMH);

/** One restaurant cooks in parallel and sends one rider. */
export const cartEta = (prepMinutes: readonly number[], travel: number): number =>
  prepMinutes.length === 0 ? 0 : Math.max(...prepMinutes) + travel;

/* ---------- normalising caller input ---------- */

export function parseAllergens(raw: readonly string[]): Allergen[] {
  const known = new Set<Allergen>();
  for (const item of raw) {
    const result = resolveAllergen(item);
    if (result.kind === 'known') known.add(result.allergen);
    else if (result.kind === 'ambiguous') {
      throw new BusinessError('AMBIGUOUS_ALLERGEN', `"${safeName(result.term)}" could mean more than one allergen.`, {
        next_action: `Ask which is meant: ${result.candidates.map((c) => ALLERGEN_LABELS[c]).join(', ')}, or something else.`,
        details: { term: safeName(result.term), candidates: [...result.candidates] },
      });
    } else {
      throw new BusinessError('UNKNOWN_ALLERGEN', `The menu data does not track "${safeName(result.term)}".`, {
        next_action: 'Tell the user this cannot be checked, and ask how to proceed. Do not drop it silently.',
        details: { term: safeName(result.term), supported: Object.keys(ALLERGEN_LABELS) },
      });
    }
  }
  return [...known].sort();
}

export function parseDiet(raw: string): Diet {
  const diet = resolveDiet(raw);
  if (!diet) {
    throw new BusinessError('UNKNOWN_DIET', `"${safeName(raw)}" is not a supported diet.`, {
      details: { supported: [...DIETS] },
    });
  }
  return diet;
}

export function parseConstraints(input: RequestConstraintsInput | undefined): {
  order: StoredConstraints;
  line: LineLimits;
} {
  if (!input) return { order: {}, line: {} };
  const diets = new Set<Diet>();
  if (input.diet !== undefined) diets.add(parseDiet(input.diet));
  if (input.veg_only) diets.add('veg');
  if (input.min_spice !== undefined && input.max_spice !== undefined && input.min_spice > input.max_spice) {
    throw new BusinessError('INVALID_INPUT', 'min_spice is above max_spice.');
  }
  const terms = [...new Set((input.exclude_terms ?? []).flatMap(tokens))].sort();
  return {
    order: {
      ...(diets.size ? { diets: [...diets].sort() } : {}),
      ...(input.exclude_allergens?.length ? { excludeAllergens: parseAllergens(input.exclude_allergens) } : {}),
      ...(terms.length ? { excludeTerms: terms } : {}),
      ...(input.max_total !== undefined
        ? { maxTotalPaise: toPaise(input.max_total), maxTotalExclusive: input.max_total_exclusive ?? false }
        : {}),
      ...(input.max_eta_minutes !== undefined ? { maxEtaMinutes: input.max_eta_minutes } : {}),
    },
    line: {
      ...(input.min_spice !== undefined ? { minSpice: input.min_spice } : {}),
      ...(input.max_spice !== undefined ? { maxSpice: input.max_spice } : {}),
    },
  };
}

const union = <T extends string>(a: readonly T[] = [], b: readonly T[] = []): T[] => [...new Set([...a, ...b])].sort();

/** Combine limits so the result is at least as strict as both. */
export function tighten(current: StoredConstraints, next: StoredConstraints): StoredConstraints {
  const merged: StoredConstraints = {};
  const diets = union(current.diets, next.diets);
  if (diets.length) merged.diets = diets;
  const allergens = union(current.excludeAllergens, next.excludeAllergens);
  if (allergens.length) merged.excludeAllergens = allergens;
  const terms = union(current.excludeTerms, next.excludeTerms);
  if (terms.length) merged.excludeTerms = terms;
  const caps = [current, next].filter((c) => c.maxTotalPaise !== undefined);
  caps.sort((a, b) => a.maxTotalPaise! - b.maxTotalPaise! || Number(b.maxTotalExclusive) - Number(a.maxTotalExclusive));
  if (caps[0]) {
    merged.maxTotalPaise = caps[0].maxTotalPaise!;
    merged.maxTotalExclusive = caps[0].maxTotalExclusive ?? false;
  }
  const etas = [current.maxEtaMinutes, next.maxEtaMinutes].filter((eta) => eta !== undefined);
  if (etas.length) merged.maxEtaMinutes = Math.min(...etas);
  return merged;
}

/* ---------- spending limit ---------- */

export interface SpendingLimit {
  paise: number;
  exclusive: boolean;
  source: 'profile_budget' | 'request_cap';
}

export function spendingLimit(profile: Pick<Profile, 'budgetPaise'>, constraints: StoredConstraints): SpendingLimit {
  const budget: SpendingLimit = { paise: profile.budgetPaise, exclusive: false, source: 'profile_budget' };
  if (constraints.maxTotalPaise === undefined) return budget;
  const cap: SpendingLimit = {
    paise: constraints.maxTotalPaise,
    exclusive: constraints.maxTotalExclusive ?? false,
    source: 'request_cap',
  };
  return cap.paise <= budget.paise ? cap : budget;
}

export const withinLimit = (totalPaise: number, limit: { paise: number; exclusive: boolean }): boolean =>
  limit.exclusive ? totalPaise < limit.paise : totalPaise <= limit.paise;

export function budgetBlocker(totalPaise: number, limit: SpendingLimit): Blocker | null {
  if (withinLimit(totalPaise, limit)) return null;
  const total = formatRupees(toRupees(totalPaise));
  const cap = formatRupees(toRupees(limit.paise));
  const what =
    limit.source === 'profile_budget'
      ? `your profile budget is ${cap}`
      : limit.exclusive
        ? `you asked for under ${cap}`
        : `you asked for at most ${cap}`;
  return {
    code: 'BUDGET_EXCEEDED',
    message: `The total would be ${total}, but ${what}.`,
    details: {
      proposed_total: toRupees(totalPaise),
      limit: toRupees(limit.paise),
      limit_exclusive: limit.exclusive,
      limit_source: limit.source,
    },
  };
}

/* ---------- dish rules ---------- */

export function dietPermits(diet: Diet, dish: Pick<DishRow, 'vegType' | 'jainFriendly'>): boolean {
  switch (diet) {
    case 'veg':
      return dish.vegType === 'veg';
    case 'jain':
      return dish.vegType === 'veg' && dish.jainFriendly;
    case 'eggetarian':
      return dish.vegType !== 'nonveg';
    case 'nonveg':
      return true;
  }
}

/** What one person eats, without their address or budget. */
export type FoodRules = Pick<Profile, 'diet' | 'allergens'>;
export const fitsFoodRules = (dish: Pick<DishRow, 'vegType' | 'jainFriendly' | 'allergens'>, rules: FoodRules): boolean =>
  dietPermits(rules.diet, dish) && !dish.allergens.some((allergen) => rules.allergens.includes(allergen));

export const excludedAllergens = (profile: Pick<Profile, 'allergens'>, constraints: StoredConstraints): Allergen[] =>
  union(profile.allergens, constraints.excludeAllergens);

export interface DishContext {
  profile: Profile;
  constraints: StoredConstraints;
  filters: DishFilters;
}

/** Every reason this dish cannot be ordered by this person, ignoring cart totals. */
export function dishBlockers(dish: DishRow, restaurant: RestaurantRow, context: DishContext): Blocker[] {
  const { profile, constraints, filters } = context;
  const name = safeName(dish.name);
  const place = safeName(restaurant.name);
  const blockers: Blocker[] = [];
  const block = (code: Blocker['code'], message: string, details?: Record<string, unknown>) =>
    blockers.push({ code, message, dish_id: dish.id, ...(details ? { details } : {}) });

  if (restaurant.city !== profile.city) {
    block('OUT_OF_CITY', `${place} is in ${restaurant.city}. Your delivery city is ${profile.city}.`);
  }
  if (!restaurant.isOpen) block('RESTAURANT_CLOSED', `${place} is closed and is not taking orders.`);

  const failedDiet = [profile.diet, ...(constraints.diets ?? [])].find((diet) => !dietPermits(diet, dish));
  if (failedDiet) {
    const why =
      failedDiet === 'jain' && dish.vegType === 'veg'
        ? 'it is not marked Jain-friendly'
        : `it is ${dish.vegType === 'nonveg' ? 'non-veg' : dish.vegType === 'egg' ? 'an egg dish' : 'veg'}`;
    block('DIET_CONFLICT', `${name} does not fit a ${DIET_LABELS[failedDiet]} diet: ${why}.`, { diet: failedDiet });
  }

  const excluded = excludedAllergens(profile, constraints);
  const listed = dish.allergens.filter((allergen) => excluded.includes(allergen));
  if (listed.length) {
    block('ALLERGEN_CONFLICT', `${name} lists ${listed.map((a) => ALLERGEN_LABELS[a]).join(' and ')}, which you avoid.`, {
      allergens: listed,
    });
  }

  const nameTokens = tokens(dish.name);
  const term = constraints.excludeTerms?.find((word) => nameTokens.includes(word));
  if (term) block('EXCLUDED_TERM', `${name} contains "${safeName(term)}", which you asked to leave out.`, { term });

  const { minSpice, maxSpice } = filters;
  if ((minSpice !== undefined && dish.spiceLevel < minSpice) || (maxSpice !== undefined && dish.spiceLevel > maxSpice)) {
    block('SPICE_OUT_OF_RANGE', `${name} is spice ${dish.spiceLevel}/5, outside the range you asked for.`, {
      spice_level: dish.spiceLevel,
      min_spice: minSpice ?? null,
      max_spice: maxSpice ?? null,
    });
  }

  const eta = dish.prepMinutes + travelMinutes(restaurant, profile);
  if (constraints.maxEtaMinutes !== undefined && eta > constraints.maxEtaMinutes) {
    block('ETA_EXCEEDED', `${name} would take about ${eta} min. You asked for ${constraints.maxEtaMinutes} min or less.`, {
      eta_minutes: eta,
      max_eta_minutes: constraints.maxEtaMinutes,
    });
  }

  if (
    filters.maxPricePaise !== undefined &&
    !withinLimit(dish.pricePaise, { paise: filters.maxPricePaise, exclusive: filters.maxPriceExclusive ?? false })
  ) {
    block('PRICE_EXCEEDED', `${name} costs ${formatRupees(toRupees(dish.pricePaise))}, above the price you asked for.`, {
      price: toRupees(dish.pricePaise),
      max_price: toRupees(filters.maxPricePaise),
    });
  }
  if (filters.minRating !== undefined && dish.rating < filters.minRating) {
    block('RATING_TOO_LOW', `${name} is rated ${dish.rating}, below ${filters.minRating}.`, { rating: dish.rating });
  }
  return blockers;
}

export function constraintsView(profile: Profile, constraints: StoredConstraints): ConstraintsView {
  return {
    diet: profile.diet,
    stricter_diets: constraints.diets ?? [],
    exclude_allergens: excludedAllergens(profile, constraints),
    exclude_terms: constraints.excludeTerms ?? [],
    budget: toRupees(profile.budgetPaise),
    max_total: constraints.maxTotalPaise === undefined ? null : toRupees(constraints.maxTotalPaise),
    max_total_exclusive: constraints.maxTotalExclusive ?? false,
    max_eta_minutes: constraints.maxEtaMinutes ?? null,
  };
}
