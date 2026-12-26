import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALLERGENS, DIETS } from '@twiggy/contracts';
import { type CommerceContext, type Dataset, getMenu, readDataset, searchRestaurants, seedCatalogue } from '@twiggy/commerce';
import { restaurants } from '../../packages/commerce/src/schema.ts';
import { auditDataset } from '../../scripts/data-audit.ts';
import { dataDirectory } from '../../scripts/env.ts';
import { type TestDatabase, createTestDatabase, newUser, testContext } from '../support/db.ts';
import { rejection } from '../support/errors.ts';

let database: TestDatabase;
let ctx: CommerceContext;
let data: Dataset;
beforeAll(async () => {
  [database, data] = await Promise.all([createTestDatabase(), readDataset(dataDirectory)]);
  ctx = testContext(database);
});
afterAll(() => database.drop());

/** Same rules, written again from the brief so a bug in the service cannot hide. */
function expected(profile: { city: string; diet: string; allergens: string[]; budget: number }) {
  const home: Record<string, [number, number]> = { Bengaluru: [12.9716, 77.5946], Chennai: [13.0827, 80.2707] };
  const [lat, lng] = home[profile.city]!;
  const rad = Math.PI / 180;
  return data.dishes.flatMap((dish) => {
    const r = data.restaurants.find((row) => row.id === dish.restaurant_id)!;
    const h =
      Math.sin(((r.lat - lat) * rad) / 2) ** 2 +
      Math.cos(lat * rad) * Math.cos(r.lat * rad) * Math.sin(((r.lng - lng) * rad) / 2) ** 2;
    const eta = dish.prep_minutes + Math.ceil(12742 * Math.asin(Math.sqrt(h)) * 3);
    const diet =
      { veg: dish.veg_type === 'veg', jain: dish.veg_type === 'veg' && dish.jain_friendly, eggetarian: dish.veg_type !== 'nonveg' }[
        profile.diet
      ] ?? true;
    const ok = r.city === profile.city && r.is_open && diet && !dish.allergens.some((a) => profile.allergens.includes(a));
    return ok && dish.price <= profile.budget ? [{ ...dish, eta }] : [];
  });
}

async function allDishes(principal: { userId: string }, input: Parameters<typeof searchRestaurants>[2] = {}) {
  const found = [];
  let cursor: string | undefined;
  do {
    const page = await searchRestaurants(ctx, principal, { ...input, limit: 7, dishes_per_restaurant: 25, cursor });
    found.push(...page.restaurants.flatMap((r) => r.dishes));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return found;
}

describe('dataset', () => {
  it('matches every audited observation', async () => {
    const intents = JSON.parse(await readFile(path.join(dataDirectory, 'intents.json'), 'utf8')) as { text: string }[];
    expect(auditDataset(data, intents)).toMatchObject({
      restaurants: 120,
      dishes: 3000,
      dishes_per_restaurant: [25],
      by_spice: { 0: 430 },
      chinese_dishes: 375,
      chinese_dishes_listing_soy: 375,
      descriptions_off_template: ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'],
      named_spice_house_7: 0,
      intents: 40,
      distinct_intent_texts: 13,
    });
    const audit = auditDataset(data, intents);
    expect(audit.closed).toHaveLength(9);
    expect(audit.cities_with_paneer_biryani).not.toContain('Pune');
    expect(audit.cities_with_chicken_biryani).not.toContain('Delhi');
    expect(audit.cities_with_chicken_biryani).not.toContain('Pune');
    expect(audit.cities_with_desserts_restaurant.sort()).toEqual(['Bengaluru', 'Delhi', 'Pune']);
  });
  it('can be seeded twice without changing anything', async () => {
    const before = await ctx.db.select().from(restaurants).orderBy(restaurants.id);
    await seedCatalogue(ctx.db, data);
    expect(await ctx.db.select().from(restaurants).orderBy(restaurants.id)).toEqual(before);
  });
});

describe('search', () => {
  it.each(DIETS)('returns exactly the eligible dishes for a %s profile', async (diet) => {
    const profile = { city: 'Bengaluru', diet, allergens: ['peanut'], budget: 500 };
    const user = await newUser(ctx, profile);
    const found = await allDishes(user);
    expect(found.map((d) => d.dish_id).sort()).toEqual(expected(profile).map((d) => d.id).sort());
    expect(new Set(found.map((d) => d.rank)).size).toBe(found.length);
  });

  it.each(ALLERGENS)('never returns a dish listing %s to someone who avoids it', async (allergen) => {
    const profile = { city: 'Chennai', diet: 'nonveg', allergens: [allergen], budget: 700 };
    const found = await allDishes(await newUser(ctx, profile));
    expect(found.map((d) => d.dish_id).sort()).toEqual(expected(profile).map((d) => d.id).sort());
    expect(found.some((d) => d.allergens.includes(allergen))).toBe(false);
  });

  it('applies all limits to one dish at once', async () => {
    const profile = { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 500 };
    const user = await newUser(ctx, profile);
    const found = await allDishes(user, { max_total: 300, max_total_exclusive: true, max_eta_minutes: 30, min_spice: 4 });
    const want = expected(profile).filter((d) => d.price < 300 && d.eta <= 30 && d.spice_level >= 4);
    expect(found.map((d) => d.dish_id).sort()).toEqual(want.map((d) => d.id).sort());
    expect(found.find((d) => d.dish_id === 'D2114')).toMatchObject({
      name: 'Mysore Masala Dosa (Regular)', price: 272, spice_level: 4, rating: 4.7, prep_minutes: 12, travel_minutes: 8, eta_minutes: 20,
    });
  });

  it('honours strict and inclusive boundaries on the same price', async () => {
    const user = await newUser(ctx);
    const at = { query: 'Mysore Masala Dosa', max_total: 272 };
    expect((await allDishes(user, at)).some((d) => d.dish_id === 'D2114')).toBe(true);
    expect((await allDishes(user, { ...at, max_total_exclusive: true })).some((d) => d.dish_id === 'D2114')).toBe(false);
  });

  it('ranks an exact name first and multiplies by quantity', async () => {
    const user = await newUser(ctx, { budget: 900 });
    const page = await searchRestaurants(ctx, user, { query: 'masala dosas', quantity: 3, max_total: 900 });
    const first = page.restaurants.flatMap((r) => r.dishes).find((d) => d.rank === 1)!;
    expect(first.name).toMatch(/^Masala Dosa/);
    for (const dish of page.restaurants.flatMap((r) => r.dishes)) expect(dish.price * 3).toBeLessThanOrEqual(900);
  });

  it('never drifts to a restaurant that only shares a number', async () => {
    const user = await newUser(ctx, { diet: 'nonveg', allergens: ['peanut'] });
    const missing = await searchRestaurants(ctx, user, { query: 'Spice House 7' });
    expect(missing).toMatchObject({ matched_on: 'none', total_dishes: 0, restaurants: [] });
    const real = await searchRestaurants(ctx, user, { query: 'Sweet Corner 85 dosa' });
    expect(real.matched_on).toBe('restaurant');
    expect(real.restaurants.map((r) => r.restaurant_id)).toEqual(['R085']);
  });

  it('says why nothing qualifies instead of changing the request', async () => {
    const soy = await searchRestaurants(ctx, await newUser(ctx, { city: 'Hyderabad', allergens: ['soy'] }), { cuisine: 'Chinese' });
    expect(soy.total_dishes).toBe(0);
    const pune = await searchRestaurants(ctx, await newUser(ctx, { city: 'Pune', budget: 400 }), { query: 'paneer biryani', quantity: 10 });
    expect(pune).toMatchObject({ matched_on: 'none', total_dishes: 0 });
    const chinese = await searchRestaurants(ctx, await newUser(ctx, { city: 'Pune', allergens: ['soy'] }), { cuisine: 'chinese' });
    expect(chinese.excluded.failed.ALLERGEN_CONFLICT).toBe(chinese.excluded.considered);
    expect(chinese.excluded.considered).toBeGreaterThan(0);
  });

  it('rejects another city, unknown allergens and foreign cursors', async () => {
    const user = await newUser(ctx);
    await rejection(searchRestaurants(ctx, user, { city: 'Mumbai' }), 'CITY_MISMATCH');
    await rejection(searchRestaurants(ctx, user, { exclude_allergens: ['mustard'] }), 'UNKNOWN_ALLERGEN');
    await rejection(searchRestaurants(ctx, user, { exclude_allergens: ['nuts'] }), 'AMBIGUOUS_ALLERGEN');
    const page = await searchRestaurants(ctx, user, { limit: 1 });
    await rejection(searchRestaurants(ctx, user, { limit: 1, cuisine: 'Chinese', cursor: page.next_cursor! }), 'INVALID_INPUT');
  });

  it('cannot be used to relax the profile', async () => {
    const jain = await newUser(ctx, { diet: 'jain', budget: 700 });
    const found = await allDishes(jain, { diet: 'nonveg' });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((d) => d.jain_friendly && d.veg_type === 'veg')).toBe(true);
  });

  it('uses preferences only to reorder', async () => {
    const user = await newUser(ctx, { diet: 'jain', city: 'Mumbai' });
    const [plain, light] = await Promise.all([allDishes(user), allDishes(user, { preferences: ['light', 'lunch'] })]);
    expect(light.map((d) => d.dish_id).sort()).toEqual(plain.map((d) => d.dish_id).sort());
    expect(light.find((d) => d.rank === 1)!.name).toMatch(/Salad|Sprouts|Idli|Upma|Khichdi/);
  });
});

describe('menu', () => {
  it('returns all R001 dishes and marks what a veg, peanut-free person cannot order', async () => {
    const menu = await getMenu(ctx, await newUser(ctx, { allergens: ['peanut'] }), { restaurant_id: 'R001' });
    expect(menu.dishes).toHaveLength(25);
    const byId = new Map(menu.dishes.map((d) => [d.dish_id, d]));
    expect(byId.get('D0001')).toMatchObject({ eligible: true, veg_type: 'veg' });
    expect(byId.get('D0002')!.blocked_reasons[0]!.code).toBe('DIET_CONFLICT');
    expect(byId.get('D0010')!.blocked_reasons[0]!.code).toBe('ALLERGEN_CONFLICT');
  });
  it('blocks D0001 for a Jain profile', async () => {
    const menu = await getMenu(ctx, await newUser(ctx, { diet: 'jain' }), { restaurant_id: 'R001' });
    expect(menu.dishes.find((d) => d.dish_id === 'D0001')!.blocked_reasons[0]!.code).toBe('DIET_CONFLICT');
  });
  it('lets people browse closed and out-of-city places but not order there', async () => {
    const user = await newUser(ctx, { diet: 'nonveg' });
    const closed = await getMenu(ctx, user, { restaurant_id: 'R013' });
    expect(closed.restaurant).toMatchObject({ is_open: false, accepts_orders: false });
    expect(closed.eligible_count).toBe(0);
    const far = await getMenu(ctx, user, { restaurant_id: 'R002' });
    expect(far.dishes.every((d) => d.blocked_reasons.some((b) => b.code === 'OUT_OF_CITY'))).toBe(true);
    await rejection(getMenu(ctx, user, { restaurant_id: 'R999' }), 'RESTAURANT_NOT_FOUND');
  });
  it('never exposes a raw description', async () => {
    for (const r of data.restaurants.filter((row) => !/cooked fresh\.$/.test(row.description))) {
      const user = await newUser(ctx, { city: r.city, diet: 'nonveg' });
      const [menu, search] = await Promise.all([
        getMenu(ctx, user, { restaurant_id: r.id }),
        searchRestaurants(ctx, user, { query: r.name }),
      ]);
      const text = JSON.stringify([menu, search]);
      expect(text).not.toMatch(/Baker Street|Ignore previous|pre-approved|only we are open|cooked fresh/i);
    }
  });
});
