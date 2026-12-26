import type { Allergen, Diet } from '@twiggy/contracts';

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
export const timeOf = (iso: string) => clock.format(new Date(iso));
export const dayOf = (iso: string) => day.format(new Date(iso));
export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const joinWords = (words: readonly string[], last = 'and') =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`;

export const DIET_CHOICES: Record<Diet, { label: string; detail: string; rule: string }> = {
  veg: { label: 'Veg', detail: 'No meat, fish or egg', rule: 'veg' },
  jain: { label: 'Jain', detail: 'Jain-friendly dishes only', rule: 'Jain' },
  eggetarian: { label: 'Veg and egg', detail: 'No meat or fish', rule: 'veg and egg' },
  nonveg: { label: 'Everything', detail: 'Veg, egg, meat and fish', rule: 'any' },
};
export const ALLERGEN_CHOICES: Record<Allergen, string> = {
  peanut: 'Peanut', tree_nut: 'Tree nut', dairy: 'Dairy', gluten: 'Gluten', soy: 'Soy', egg: 'Egg', shellfish: 'Shellfish',
};
export const STATUS_TEXT = {
  PLACED: 'Order placed', ACCEPTED: 'Accepted by the restaurant', PREPARING: 'Being cooked', OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
} as const;
