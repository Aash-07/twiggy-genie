import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Dataset, readDataset } from '@twiggy/commerce';
import { dataDirectory } from './env.ts';

/** Facts about the supplied files. Nothing in the running product reads this. */
export function auditDataset(data: Dataset, intents: { text: string }[]) {
  const count = (values: readonly (string | number)[]) => {
    const totals: Record<string, number> = {};
    for (const value of values) totals[value] = (totals[value] ?? 0) + 1;
    return totals;
  };
  const place = new Map(data.restaurants.map((r) => [r.id, r]));
  const at = (id: string) => place.get(id)!;
  const template = /^[A-Za-z ]+ favourites in [A-Za-z]+, cooked fresh\.$/;
  const chinese = data.dishes.filter((d) => at(d.restaurant_id).cuisine === 'Chinese');
  const cities = [...new Set(data.restaurants.map((r) => r.city))];
  const citiesWith = (words: RegExp) =>
    cities.filter((city) => data.dishes.some((d) => at(d.restaurant_id).city === city && words.test(d.name)));
  const dishesPer = Object.values(count(data.dishes.map((d) => d.restaurant_id)));
  return {
    restaurants: data.restaurants.length,
    dishes: data.dishes.length,
    dishes_per_restaurant: [...new Set(dishesPer)],
    closed: data.restaurants.filter((r) => !r.is_open).map((r) => r.id),
    by_city: count(data.restaurants.map((r) => r.city)),
    by_cuisine: count(data.restaurants.map((r) => r.cuisine)),
    by_diet: count(data.dishes.map((d) => d.veg_type)),
    jain_friendly: data.dishes.filter((d) => d.jain_friendly).length,
    by_spice: count(data.dishes.map((d) => d.spice_level)),
    by_allergen: count(data.dishes.flatMap((d) => d.allergens)),
    chinese_dishes: chinese.length,
    chinese_dishes_listing_soy: chinese.filter((d) => d.allergens.includes('soy')).length,
    descriptions_off_template: data.restaurants.filter((r) => !template.test(r.description)).map((r) => r.id),
    cities_with_paneer_biryani: citiesWith(/paneer biryani/i),
    cities_with_chicken_biryani: citiesWith(/chicken biryani/i),
    cities_with_desserts_restaurant: [
      ...new Set(data.restaurants.filter((r) => r.cuisine === 'Desserts').map((r) => r.city)),
    ],
    named_spice_house_7: data.restaurants.filter((r) => /^spice house 7$/i.test(r.name)).length,
    intents: intents.length,
    distinct_intent_texts: new Set(intents.map((intent) => intent.text)).size,
  };
}

if (process.argv[1] === import.meta.filename) {
  const data = await readDataset(dataDirectory);
  const intents = JSON.parse(await readFile(path.join(dataDirectory, 'intents.json'), 'utf8')) as { text: string }[];
  console.log(JSON.stringify(auditDataset(data, intents), null, 2));
}
