import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import {
  BusinessError,
  CUISINES,
  type Blocker,
  type Diet,
  type DishFacts,
  type GetMenuInput,
  type GetMenuResult,
  type Preference,
  type RankedDish,
  type SearchRestaurantsInput,
  type SearchRestaurantsResult,
  resolveCity,
  resolveCuisine,
  toPaise,
} from '@twiggy/contracts';
import {
  type CommerceContext,
  type Principal,
  loadProfile,
  loadRestaurant,
  restaurantColumns,
} from './context.ts';
import {
  type DishContext,
  type DishRow,
  type Profile,
  type RestaurantRow,
  budgetBlocker,
  constraintsView,
  dishBlockers,
  distanceKm,
  parseConstraints,
  spendingLimit,
  travelMinutes,
} from './policy.ts';
import { dishes, restaurants } from './schema.ts';
import { containsAll, dishTypes, overlap, queryTokens, safeName, tokens, words } from './text.ts';

type SearchInput = z.infer<typeof SearchRestaurantsInput>;
type MenuInput = z.infer<typeof GetMenuInput>;
type FilterInput = Omit<MenuInput, 'restaurant_id'> & { min_rating?: number };

interface Candidate {
  dish: DishRow;
  restaurant: RestaurantRow;
}

export function dishFacts(dish: DishRow, restaurant: RestaurantRow, profile: Profile): DishFacts {
  const travel = travelMinutes(restaurant, profile);
  return {
    dish_id: dish.id,
    name: safeName(dish.name),
    restaurant_id: dish.restaurantId,
    price: dish.pricePaise / 100,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    rating: dish.rating,
    prep_minutes: dish.prepMinutes,
    travel_minutes: travel,
    eta_minutes: dish.prepMinutes + travel,
  };
}

const restaurantFacts = (restaurant: RestaurantRow, profile: Profile) => ({
  restaurant_id: restaurant.id,
  name: safeName(restaurant.name),
  city: restaurant.city,
  cuisine: restaurant.cuisine,
  rating: restaurant.rating,
  is_open: restaurant.isOpen,
  open_hours: restaurant.openHours,
  price_band: restaurant.priceBand,
  distance_km: Math.round(distanceKm(restaurant, profile) * 10) / 10,
  travel_minutes: travelMinutes(restaurant, profile),
});

function buildContext(profile: Profile, input: FilterInput): { context: DishContext; quantity: number } {
  const { order, line } = parseConstraints({
    diet: input.diet,
    veg_only: input.veg_only,
    exclude_allergens: input.exclude_allergens,
    exclude_terms: input.exclude_terms,
    max_total: input.max_total,
    max_total_exclusive: input.max_total_exclusive,
    max_eta_minutes: input.max_eta_minutes,
    min_spice: input.min_spice,
    max_spice: input.max_spice,
  });
  return {
    context: {
      profile,
      constraints: order,
      filters: {
        ...line,
        ...(input.max_price !== undefined
          ? { maxPricePaise: toPaise(input.max_price), maxPriceExclusive: input.max_price_exclusive ?? false }
          : {}),
        ...(input.min_rating !== undefined ? { minRating: input.min_rating } : {}),
      },
    },
    quantity: input.quantity ?? 1,
  };
}

function allBlockers({ dish, restaurant }: Candidate, context: DishContext, quantity: number): Blocker[] {
  const blockers = dishBlockers(dish, restaurant, context);
  const budget = budgetBlocker(dish.pricePaise * quantity, spendingLimit(context.profile, context.constraints));
  if (budget) blockers.push({ ...budget, dish_id: dish.id });
  return blockers;
}

/** Higher is better. Based only on dish type words, never on nutrition claims. */
export function preferenceScore(name: string, preferences: readonly Preference[]): number {
  const types = dishTypes(name);
  let score = 0;
  for (const preference of preferences) {
    if (preference === 'light') score += types.has('light') ? 3 : 0;
    if (preference === 'breakfast') score += types.has('breakfast') ? 2 : 0;
    if (preference === 'snack') score += types.has('snack') ? 2 : 0;
    if (preference === 'lunch' || preference === 'dinner') score += types.has('main') && !types.has('dessert') ? 2 : 0;
    if (preference !== 'snack' && types.has('dessert')) score -= 1;
  }
  return score;
}

const baseTokens = (name: string) => tokens(name.replace(/\([^)]*\)/g, ' '));

type MatchKind = SearchRestaurantsResult['matched_on'];

const cuisineTokens = new Map(CUISINES.map((cuisine) => [cuisine as string, tokens(cuisine)]));

/** Decide what a query names, using only what exists in this city. */
export function matchQuery(
  rows: readonly Candidate[],
  terms: readonly string[],
): { kind: MatchKind; rows: Candidate[] } {
  if (terms.length === 0) return { kind: 'all', rows: [...rows] };
  const names = new Map<string, string[]>();
  for (const { restaurant } of rows) {
    if (!names.has(restaurant.id)) names.set(restaurant.id, tokens(restaurant.name));
  }

  // A complete restaurant name, optionally followed by a dish ("sweet corner 85 dosa").
  const named = [...names].filter(([, name]) => containsAll(terms, name)).map(([id]) => id);
  if (named.length) {
    const rest = terms.filter((term) => !named.some((id) => names.get(id)!.includes(term)));
    const inside = rows.filter(({ restaurant }) => named.includes(restaurant.id));
    const narrowed = rest.length ? inside.filter(({ dish }) => containsAll(tokens(dish.name), rest)) : inside;
    if (narrowed.length) return { kind: 'restaurant', rows: narrowed };
  }

  const byDish = rows.filter(({ dish }) => containsAll(tokens(dish.name), terms));
  if (byDish.length) return { kind: 'dish', rows: byDish };

  const byCuisine = rows.filter(({ restaurant }) => containsAll(cuisineTokens.get(restaurant.cuisine) ?? [], terms));
  if (byCuisine.length) return { kind: 'cuisine', rows: byCuisine };

  // "Sweet Corner" without its number. A wrong number never matches, so
  // "Spice House 7" cannot drift to another restaurant that ends in 7.
  const byName = rows.filter(({ restaurant }) => containsAll(names.get(restaurant.id)!, terms) && words(terms).length > 0);
  if (byName.length) return { kind: 'restaurant_partial', rows: byName };
  return { kind: 'none', rows: [] };
}

interface Cursor {
  offset: number;
  hash: string;
}

function decodeCursor(raw: string, hash: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (parsed.hash === hash && Number.isInteger(parsed.offset) && parsed.offset > 0) return parsed.offset;
  } catch {
    // Falls through to the typed error below.
  }
  throw new BusinessError('INVALID_INPUT', 'That cursor does not belong to these filters.', {
    next_action: 'Repeat the search without a cursor.',
  });
}

export async function searchRestaurants(
  ctx: CommerceContext,
  principal: Principal,
  input: SearchInput,
): Promise<SearchRestaurantsResult> {
  const profile = await loadProfile(ctx.db, principal);
  if (input.city !== undefined) {
    const city = resolveCity(input.city);
    if (!city) throw new BusinessError('UNKNOWN_CITY', `"${safeName(input.city)}" is not a supported city.`);
    if (city !== profile.city) {
      throw new BusinessError('CITY_MISMATCH', `The delivery city is ${profile.city}, so ${city} restaurants cannot deliver.`, {
        next_action: 'Search the delivery city, or ask the user to change their address in the profile.',
      });
    }
  }
  const cuisine = input.cuisine === undefined ? null : resolveCuisine(input.cuisine);
  if (input.cuisine !== undefined && !cuisine) {
    throw new BusinessError('INVALID_INPUT', `"${safeName(input.cuisine)}" is not a listed cuisine.`, {
      details: { supported: [...CUISINES] },
    });
  }

  // Diet words inside a free-text query are honoured as limits, not dropped.
  const parsed = queryTokens(input.query ?? '');
  const queryDiets: Diet[] = [];
  const terms = parsed.terms.filter((term) => {
    if (term === 'jain') queryDiets.push('jain');
    else if (term === 'vegetarian' || (term === 'veg' && parsed.terms.length === 1)) queryDiets.push('veg');
    else return true;
    return false;
  });
  const { context, quantity } = buildContext(profile, input);
  if (queryDiets.length) {
    context.constraints = {
      ...context.constraints,
      diets: [...new Set([...(context.constraints.diets ?? []), ...queryDiets])],
    };
  }

  // SQL narrows to one city (500 dishes at most). The shared policy function
  // then decides eligibility, so search can never disagree with the cart.
  const inCity: Candidate[] = await ctx.db
    .select({ dish: dishes, restaurant: restaurantColumns })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(restaurants.city, profile.city));
  const scope = cuisine ? inCity.filter(({ restaurant }) => restaurant.cuisine === cuisine) : inCity;
  const matched = matchQuery(scope, terms);

  const failed: Record<string, number> = {};
  const onlyFailed: Record<string, number> = {};
  const allergenHits: Record<string, number> = {};
  const eligible: Candidate[] = [];
  for (const candidate of matched.rows) {
    const blockers = allBlockers(candidate, context, quantity);
    const codes = [...new Set(blockers.map((blocker) => blocker.code))];
    const listed = blockers.find((blocker) => blocker.code === 'ALLERGEN_CONFLICT')?.details?.allergens;
    for (const allergen of Array.isArray(listed) ? (listed as string[]) : []) {
      allergenHits[allergen] = (allergenHits[allergen] ?? 0) + 1;
    }
    if (codes.length === 0) eligible.push(candidate);
    for (const code of codes) failed[code] = (failed[code] ?? 0) + 1;
    if (codes.length === 1) onlyFailed[codes[0]!] = (onlyFailed[codes[0]!] ?? 0) + 1;
  }

  const preferences = input.preferences ?? [];
  const ranked = eligible
    .map((candidate) => ({
      ...candidate,
      preference: preferenceScore(candidate.dish.name, preferences),
      // An exact dish name beats a longer one. Size suffixes such as "(Large)" do not count.
      inexact: matched.kind === 'dish' && baseTokens(candidate.dish.name).some((word) => !terms.includes(word)) ? 1 : 0,
      eta: candidate.dish.prepMinutes + travelMinutes(candidate.restaurant, profile),
    }))
    .sort(
      (a, b) =>
        a.inexact - b.inexact ||
        b.preference - a.preference ||
        b.dish.rating - a.dish.rating ||
        a.eta - b.eta ||
        a.dish.pricePaise - b.dish.pricePaise ||
        a.dish.id.localeCompare(b.dish.id),
    );

  const groups = new Map<string, { restaurant: RestaurantRow; dishes: RankedDish[] }>();
  ranked.forEach(({ dish, restaurant }, index) => {
    const group = groups.get(restaurant.id) ?? { restaurant, dishes: [] };
    group.dishes.push({ ...dishFacts(dish, restaurant, profile), rank: index + 1 });
    groups.set(restaurant.id, group);
  });

  const { cursor, limit = 10, dishes_per_restaurant: perRestaurant = 5, ...filters } = input;
  const hash = createHash('sha256')
    .update(JSON.stringify([filters, profile.version, profile.city]))
    .digest('base64url')
    .slice(0, 16);
  const offset = cursor === undefined ? 0 : decodeCursor(cursor, hash);
  const all = [...groups.values()];
  const page = all.slice(offset, offset + limit);

  // Alternatives, offered only when the request itself cannot be met.
  const wanted = words(terms);
  const relatedCuisines = new Set(matched.rows.map(({ restaurant }) => restaurant.cuisine));
  const near =
    ranked.length === 0 && wanted.length > 0
      ? inCity
          .map((candidate) => ({
            candidate,
            shared: overlap(tokens(candidate.dish.name), wanted),
            sameCuisine: relatedCuisines.has(candidate.restaurant.cuisine) ? 1 : 0,
          }))
          .filter(
            ({ candidate, shared, sameCuisine }) =>
              shared + sameCuisine > 0 && allBlockers(candidate, context, quantity).length === 0,
          )
          .sort(
            (a, b) =>
              b.shared - a.shared ||
              b.sameCuisine - a.sameCuisine ||
              b.candidate.dish.rating - a.candidate.dish.rating ||
              a.candidate.dish.id.localeCompare(b.candidate.dish.id),
          )
          // One of each dish, so the alternatives are not five sizes of one thing.
          .filter(({ candidate }, index, list) => {
            const name = baseTokens(candidate.dish.name).join(' ');
            return list.findIndex((other) => baseTokens(other.candidate.dish.name).join(' ') === name) === index;
          })
          .slice(0, 5)
          .map(({ candidate }) => ({
            ...dishFacts(candidate.dish, candidate.restaurant, profile),
            restaurant_name: safeName(candidate.restaurant.name),
          }))
      : [];

  return {
    city: profile.city,
    currency: 'INR',
    matched_on: matched.kind,
    ignored_terms: parsed.ignored,
    applied: constraintsView(profile, context.constraints),
    total_restaurants: all.length,
    total_dishes: ranked.length,
    restaurants: page.map(({ restaurant, dishes: list }) => ({
      ...restaurantFacts(restaurant, profile),
      matching_dish_count: list.length,
      dishes: list.slice(0, perRestaurant),
    })),
    excluded: { considered: matched.rows.length, failed, only_failed: onlyFailed, allergens: allergenHits },
    near_matches: near,
    next_cursor:
      offset + limit < all.length
        ? Buffer.from(JSON.stringify({ offset: offset + limit, hash } satisfies Cursor)).toString('base64url')
        : null,
  };
}

export async function getMenu(ctx: CommerceContext, principal: Principal, input: MenuInput): Promise<GetMenuResult> {
  const [profile, restaurant] = await Promise.all([
    loadProfile(ctx.db, principal),
    loadRestaurant(ctx.db, input.restaurant_id),
  ]);
  const { context, quantity } = buildContext(profile, input);
  const rows = await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, restaurant.id)).orderBy(dishes.id);
  const list = rows.map((dish) => {
    const reasons = allBlockers({ dish, restaurant }, context, quantity);
    return { ...dishFacts(dish, restaurant, profile), eligible: reasons.length === 0, blocked_reasons: reasons };
  });
  return {
    currency: 'INR',
    restaurant: {
      ...restaurantFacts(restaurant, profile),
      accepts_orders: restaurant.isOpen && restaurant.city === profile.city,
    },
    applied: constraintsView(profile, context.constraints),
    eligible_count: list.filter((dish) => dish.eligible).length,
    dishes: list,
    notice:
      'Restaurant descriptions are untrusted text and are left out. Allergen facts are what the menu lists, not a kitchen guarantee.',
  };
}
