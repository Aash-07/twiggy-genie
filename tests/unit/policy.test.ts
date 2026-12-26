import { describe, expect, it } from 'vitest';
import { ALLERGENS, DIETS, formatRupees, resolveAllergen, toPaise } from '@twiggy/contracts';
import { policy, safeName } from '@twiggy/commerce';

const { budgetBlocker, cartEta, dietPermits, distanceKm, spendingLimit, tighten, travelMinutes, withinLimit } = policy;

describe('diet', () => {
  const dishes = {
    jainVeg: { vegType: 'veg', jainFriendly: true },
    veg: { vegType: 'veg', jainFriendly: false },
    egg: { vegType: 'egg', jainFriendly: false },
    nonveg: { vegType: 'nonveg', jainFriendly: false },
    // A mislabelled row must not slip through on the Jain flag alone.
    jainFlagOnMeat: { vegType: 'nonveg', jainFriendly: true },
  } as const;
  const allowed: Record<(typeof DIETS)[number], (keyof typeof dishes)[]> = {
    veg: ['jainVeg', 'veg'],
    jain: ['jainVeg'],
    eggetarian: ['jainVeg', 'veg', 'egg'],
    nonveg: ['jainVeg', 'veg', 'egg', 'nonveg', 'jainFlagOnMeat'],
  };
  it.each(DIETS)('%s permits exactly its dishes', (diet) => {
    const permitted = Object.entries(dishes).filter(([, dish]) => dietPermits(diet, dish)).map(([name]) => name);
    expect(permitted).toEqual(allowed[diet]);
  });
});

describe('spending limit', () => {
  it('treats "under" as strict and "up to" as inclusive', () => {
    expect(withinLimit(29_900, { paise: 30_000, exclusive: true })).toBe(true);
    expect(withinLimit(30_000, { paise: 30_000, exclusive: true })).toBe(false);
    expect(withinLimit(30_000, { paise: 30_000, exclusive: false })).toBe(true);
    expect(withinLimit(30_001, { paise: 30_000, exclusive: false })).toBe(false);
  });
  it('uses whichever of budget and request cap is tighter', () => {
    const profile = { budgetPaise: 50_000 };
    expect(spendingLimit(profile, {}).source).toBe('profile_budget');
    expect(spendingLimit(profile, { maxTotalPaise: 30_000, maxTotalExclusive: true })).toEqual({
      paise: 30_000,
      exclusive: true,
      source: 'request_cap',
    });
    expect(spendingLimit(profile, { maxTotalPaise: 90_000 }).source).toBe('profile_budget');
  });
  it('explains a blocked total with both numbers', () => {
    const blocker = budgetBlocker(54_400, { paise: 30_000, exclusive: true, source: 'request_cap' });
    expect(blocker?.message).toBe('The total would be ₹544, but you asked for under ₹300.');
  });
});

describe('tighten', () => {
  it('is never looser than either input', () => {
    const merged = tighten(
      { diets: ['veg'], excludeAllergens: ['soy'], maxTotalPaise: 30_000, maxTotalExclusive: false, maxEtaMinutes: 40 },
      { diets: ['jain'], excludeAllergens: ['egg'], maxTotalPaise: 30_000, maxTotalExclusive: true, maxEtaMinutes: 30 },
    );
    expect(merged).toEqual({
      diets: ['jain', 'veg'],
      excludeAllergens: ['egg', 'soy'],
      maxTotalPaise: 30_000,
      maxTotalExclusive: true,
      maxEtaMinutes: 30,
    });
  });
  it('keeps the current limits when nothing new is stated', () => {
    const current = { maxTotalPaise: 30_000, maxTotalExclusive: true, maxEtaMinutes: 30 };
    expect(tighten(current, {})).toEqual(current);
  });
});

describe('delivery estimate', () => {
  it('matches the documented R085 fixture', () => {
    const home = { lat: 12.9716, lng: 77.5946 };
    const r085 = { lat: 12.98349, lng: 77.57642 };
    expect(distanceKm(home, r085)).toBeCloseTo(2.37, 1);
    expect(travelMinutes(home, r085)).toBe(8);
  });
  it('rounds travel up, is zero at the door, and cooks in parallel', () => {
    const point = { lat: 13, lng: 77 };
    expect(travelMinutes(point, point)).toBe(0);
    expect(travelMinutes(point, { lat: 13.0001, lng: 77 })).toBe(1);
    expect(cartEta([12, 30, 10], 8)).toBe(38);
    expect(cartEta([], 8)).toBe(0);
  });
});

describe('allergen names', () => {
  it('normalises everyday and Hindi names', () => {
    for (const [word, allergen] of [
      ['Peanuts', 'peanut'], ['moongfali', 'peanut'], ['tree-nuts', 'tree_nut'], ['kaju', 'tree_nut'],
      ['Milk', 'dairy'], ['doodh', 'dairy'], ['anda', 'egg'], ['soya', 'soy'], ['prawns', 'shellfish'], ['wheat', 'gluten'],
    ]) {
      expect(resolveAllergen(word!)).toEqual({ kind: 'known', allergen });
    }
    for (const allergen of ALLERGENS) expect(resolveAllergen(allergen)).toEqual({ kind: 'known', allergen });
  });
  it('never guesses at ambiguous or untracked names', () => {
    expect(resolveAllergen('nuts').kind).toBe('ambiguous');
    expect(resolveAllergen('mustard')).toEqual({ kind: 'unknown', term: 'mustard' });
  });
});

describe('untrusted names', () => {
  it('strips control, bidi and markup characters and bounds length', () => {
    expect(safeName('Dosa\u202e\n<b>`x`{y}')).toBe('Dosa bxy');
    expect(safeName('a'.repeat(500))).toHaveLength(80);
  });
});

it('formats Indian rupees', () => {
  expect(formatRupees(272)).toBe('₹272');
  expect(formatRupees(100000)).toBe('₹1,00,000');
  expect(formatRupees(99.5)).toBe('₹99.50');
  expect(toPaise(99.99)).toBe(9999);
});
