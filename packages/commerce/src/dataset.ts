import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AllergenSchema, CitySchema, CUISINES, VegTypeSchema, toPaise } from '@twiggy/contracts';
import type { Db } from './db.ts';
import { dishes, restaurants } from './schema.ts';

const RestaurantRecord = z.strictObject({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1).max(200),
  city: CitySchema,
  cuisine: z.enum(CUISINES),
  description: z.string().max(2000),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.int().min(1).max(4),
});
const DishRecord = z.strictObject({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1).max(200),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  // The README says 1–5. The file contains 430 rows at 0, so 0 is accepted and preserved.
  spice_level: z.int().min(0).max(5),
  allergens: z.array(AllergenSchema),
  price: z.number().positive(),
  prep_minutes: z.int().positive(),
  rating: z.number().min(0).max(5),
});
export type RestaurantRecord = z.infer<typeof RestaurantRecord>;
export type DishRecord = z.infer<typeof DishRecord>;
export interface Dataset {
  restaurants: RestaurantRecord[];
  dishes: DishRecord[];
}

export async function readDataset(directory: string): Promise<Dataset> {
  const read = async (file: string) => JSON.parse(await readFile(path.join(directory, file), 'utf8')) as unknown;
  const [rawRestaurants, rawDishes] = await Promise.all([read('restaurants.json'), read('dishes.json')]);
  const data: Dataset = {
    restaurants: z.array(RestaurantRecord).parse(rawRestaurants),
    dishes: z.array(DishRecord).parse(rawDishes),
  };
  const ids = new Set(data.restaurants.map((r) => r.id));
  if (ids.size !== data.restaurants.length) throw new Error('Duplicate restaurant ID in the dataset.');
  if (new Set(data.dishes.map((d) => d.id)).size !== data.dishes.length) throw new Error('Duplicate dish ID in the dataset.');
  const orphan = data.dishes.find((d) => !ids.has(d.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} points at unknown restaurant ${orphan.restaurant_id}.`);
  return data;
}

const CHUNK = 500;

/** Upserts by ID, so running it again changes nothing and never touches users or orders. */
export async function seedCatalogue(db: Db, data: Dataset): Promise<void> {
  const restaurantRows = data.restaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
  }));
  const dishRows = data.dishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    pricePaise: toPaise(d.price),
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));
  await db.transaction(async (tx) => {
    for (let i = 0; i < restaurantRows.length; i += CHUNK) {
      await tx
        .insert(restaurants)
        .values(restaurantRows.slice(i, i + CHUNK))
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }
    for (let i = 0; i < dishRows.length; i += CHUNK) {
      await tx
        .insert(dishes)
        .values(dishRows.slice(i, i + CHUNK))
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            pricePaise: sql`excluded.price_paise`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });
}
