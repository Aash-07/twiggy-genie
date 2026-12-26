import { z } from 'zod';

/** Closed vocabularies shared by every layer. */
export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export type City = (typeof CITIES)[number];

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const CUISINES = [
  'South Indian',
  'Chinese',
  'Street Food',
  'Healthy',
  'North Indian',
  'Seafood',
  'Biryani',
  'Desserts',
] as const;
export type Cuisine = (typeof CUISINES)[number];

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Soft ranking hints. They reorder results and never remove or admit a dish. */
export const PREFERENCES = ['light', 'breakfast', 'lunch', 'snack', 'dinner'] as const;
export type Preference = (typeof PREFERENCES)[number];

export const CitySchema = z.enum(CITIES);
export const DietSchema = z.enum(DIETS);
export const AllergenSchema = z.enum(ALLERGENS);
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export const VegTypeSchema = z.enum(VEG_TYPES);

const key = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Everyday words, including romanised and Devanagari Hindi, mapped to the
 * dataset's seven allergen codes. Words that could mean more than one code
 * live in AMBIGUOUS_ALLERGENS and are never resolved silently.
 */
export const ALLERGEN_ALIASES: Readonly<Record<string, Allergen>> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongfali: 'peanut',
  mungfali: 'peanut',
  mungphali: 'peanut',
  moongphali: 'peanut',
  singdana: 'peanut',
  shengdana: 'peanut',
  मूंगफली: 'peanut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  kaju: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  badam: 'tree_nut',
  pistachio: 'tree_nut',
  pista: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  akhrot: 'tree_nut',
  काजू: 'tree_nut',
  बादाम: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  doodh: 'dairy',
  curd: 'dairy',
  dahi: 'dairy',
  yogurt: 'dairy',
  yoghurt: 'dairy',
  cheese: 'dairy',
  cream: 'dairy',
  malai: 'dairy',
  makhan: 'dairy',
  ghee: 'dairy',
  lassi: 'dairy',
  दही: 'dairy',
  दूध: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  gehu: 'gluten',
  gehun: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  suji: 'gluten',
  sooji: 'gluten',
  rava: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soyabean: 'soy',
  tofu: 'soy',
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  ande: 'egg',
  अंडा: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  shrimps: 'shellfish',
  crab: 'shellfish',
  crabs: 'shellfish',
  lobster: 'shellfish',
  jhinga: 'shellfish',
  squid: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  oyster: 'shellfish',
  oysters: 'shellfish',
  crustacean: 'shellfish',
  crustaceans: 'shellfish',
};

export const AMBIGUOUS_ALLERGENS: Readonly<Record<string, readonly Allergen[]>> = {
  nut: ['peanut', 'tree_nut'],
  nuts: ['peanut', 'tree_nut'],
  'dry fruit': ['tree_nut', 'peanut'],
  'dry fruits': ['tree_nut', 'peanut'],
  seafood: ['shellfish'],
};

export type AllergenResolution =
  | { kind: 'known'; allergen: Allergen }
  | { kind: 'ambiguous'; term: string; candidates: readonly Allergen[] }
  | { kind: 'unknown'; term: string };

export function resolveAllergen(raw: string): AllergenResolution {
  const term = key(raw);
  const direct = ALLERGEN_ALIASES[term];
  if (direct) return { kind: 'known', allergen: direct };
  const ambiguous = AMBIGUOUS_ALLERGENS[term];
  if (ambiguous) return { kind: 'ambiguous', term, candidates: ambiguous };
  return { kind: 'unknown', term };
}

const DIET_ALIASES: Readonly<Record<string, Diet>> = {
  veg: 'veg',
  vegetarian: 'veg',
  'pure veg': 'veg',
  shakahari: 'veg',
  jain: 'jain',
  egg: 'eggetarian',
  eggetarian: 'eggetarian',
  'veg egg': 'eggetarian',
  nonveg: 'nonveg',
  'non veg': 'nonveg',
  'non vegetarian': 'nonveg',
  nonvegetarian: 'nonveg',
};

export function resolveDiet(raw: string): Diet | null {
  return DIET_ALIASES[key(raw)] ?? null;
}

const CITY_ALIASES: Readonly<Record<string, City>> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  hyderabad: 'Hyderabad',
  chennai: 'Chennai',
  madras: 'Chennai',
  pune: 'Pune',
};

export function resolveCity(raw: string): City | null {
  return CITY_ALIASES[key(raw)] ?? null;
}

export function resolveCuisine(raw: string): Cuisine | null {
  const wanted = key(raw);
  if (wanted === 'dessert' || wanted === 'sweets' || wanted === 'mithai') return 'Desserts';
  return CUISINES.find((cuisine) => key(cuisine) === wanted) ?? null;
}

export const ALLERGEN_LABELS: Readonly<Record<Allergen, string>> = {
  peanut: 'peanut',
  tree_nut: 'tree nut',
  dairy: 'dairy',
  gluten: 'gluten',
  soy: 'soy',
  egg: 'egg',
  shellfish: 'shellfish',
};

export const DIET_LABELS: Readonly<Record<Diet, string>> = {
  veg: 'veg',
  jain: 'Jain',
  eggetarian: 'eggetarian',
  nonveg: 'non-veg',
};

/**
 * City-centre points used when an address has no coordinates. These are public
 * landmark coordinates chosen for this simulation, not surveyed values. The UI
 * labels any ETA based on them as an estimate.
 */
export const CITY_CENTRES: Readonly<Record<City, { lat: number; lng: number; label: string }>> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, label: 'Bengaluru city centre' },
  Mumbai: { lat: 19.076, lng: 72.8777, label: 'Mumbai city centre' },
  Delhi: { lat: 28.6139, lng: 77.209, label: 'Delhi city centre' },
  Hyderabad: { lat: 17.385, lng: 78.4867, label: 'Hyderabad city centre' },
  Chennai: { lat: 13.0827, lng: 80.2707, label: 'Chennai city centre' },
  Pune: { lat: 18.5204, lng: 73.8567, label: 'Pune city centre' },
};
