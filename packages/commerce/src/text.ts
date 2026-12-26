/** Name matching. Deliberately small: exact tokens after light normalisation. */

const SYNONYMS: Readonly<Record<string, string>> = {
  biriyani: 'biryani',
  briyani: 'biryani',
  biriani: 'biryani',
  murgh: 'chicken',
  murg: 'chicken',
  gosht: 'mutton',
  jhinga: 'prawn',
  shrimp: 'prawn',
  anda: 'egg',
  machli: 'fish',
  machhli: 'fish',
  chawal: 'rice',
  veggie: 'veg',
  vegetable: 'veg',
  dessert: 'dessert',
  sweet: 'sweet',
};

/** Words that never name a dish, a cuisine or a restaurant in this catalogue. */
const FILLER = new Set(
  (
    'a an the some any something anything me my i we us you please pls order get want need give bring show find ' +
    'food dish dishes meal item items option options good nice tasty best with without and or for of from in at to ' +
    'restaurant restaurants place near nearby around spicy mild light hot cheap under below'
  ).split(' '),
);

const singular = (word: string): string => {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
};

export function tokens(value: string): string[] {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singular)
    .map((word) => SYNONYMS[word] ?? word);
}

const FILLER_TOKENS = new Set([...FILLER].flatMap(tokens));

export function queryTokens(query: string): { terms: string[]; ignored: string[] } {
  const terms: string[] = [];
  const ignored: string[] = [];
  for (const token of tokens(query)) (FILLER_TOKENS.has(token) ? ignored : terms).push(token);
  return { terms: [...new Set(terms)], ignored: [...new Set(ignored)] };
}

export const containsAll = (haystack: readonly string[], needles: readonly string[]): boolean =>
  needles.length > 0 && needles.every((needle) => haystack.includes(needle));

export const overlap = (haystack: readonly string[], needles: readonly string[]): number =>
  needles.filter((needle) => haystack.includes(needle)).length;

const isNumber = (token: string) => /^\p{N}+$/u.test(token);
export const words = (list: readonly string[]): string[] => list.filter((token) => !isNumber(token));

/**
 * Catalogue names are untrusted. Strip control, bidi and zero-width characters
 * and bound the length before a name reaches any output.
 */
export function safeName(raw: string): string {
  const clean = raw
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/[<>{}`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean;
}

export function maskAddress(line: string, city: string): string {
  const trimmed = line.trim();
  return `${trimmed.slice(0, Math.min(3, Math.ceil(trimmed.length / 3)))}•••, ${city}`;
}

/* ---------- dish types, used only for soft ranking ---------- */

const TYPE_WORDS = {
  dessert: ['jamun', 'rasmalai', 'custard', 'brownie', 'chikki'],
  light: ['salad', 'sprout', 'idli', 'upma', 'khichdi'],
  breakfast: ['idli', 'dosa', 'medu', 'upma', 'paratha'],
  snack: ['puri', 'bhel', 'dabeli', 'pav', 'chaat', 'roll', 'medu', 'manchurian'],
  main: [
    'biryani', 'thali', 'curry', 'masala', 'makhani', 'rice', 'noodle', 'khichdi', 'bowl', 'paneer',
    'bhature', 'josh', 'chicken', 'chettinad', 'salad', 'paratha', 'dosa',
  ],
} as const;

export type DishType = keyof typeof TYPE_WORDS;

export function dishTypes(name: string): Set<DishType> {
  const list = tokens(name);
  const found = new Set<DishType>();
  for (const [type, vocabulary] of Object.entries(TYPE_WORDS) as [DishType, readonly string[]][]) {
    if (vocabulary.some((word) => list.includes(word))) found.add(type);
  }
  return found;
}
