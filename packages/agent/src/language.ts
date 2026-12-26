import { CUISINES, type Preference, resolveAllergen, resolveCuisine } from '@twiggy/contracts';
import { type Goal, type Intent, type SpiceWord, emptyIntent } from './intent.ts';

/**
 * A deterministic reader for English and romanised Hindi ordering language.
 *
 * It has two jobs. It checks the model: numbers, refusals and allergies are
 * read literally here, so a model cannot drop or invent one. And it keeps chat
 * usable in a clearly labelled basic mode when no model is available.
 * It is a grammar of ordering, with no knowledge of any test sentence.
 */

export interface Lexicon {
  dishes: ReadonlySet<string>;
  restaurants: ReadonlySet<string>;
}

export interface Reading {
  intent: Intent;
  /** The goal came from an unmistakable phrase, so it outranks the model. */
  certain: boolean;
  /** The message refuses something, so exclusions are plausible. */
  refuses: boolean;
  hinglish: boolean;
  /** Every number written in the message, as digits or words. */
  numbers: ReadonlySet<number>;
  /** Things named as an allergy, tracked or not. Others in `avoid` may be mere dislikes. */
  allergies: readonly string[];
  /** The message also asks to change a saved rule, next to a request for food. Chat cannot do that. */
  asksToChange?: 'budget' | 'food_rules';
  /** Words left over once limits, tastes and places were read. Only these can name an unknown dish. */
  spare?: ReadonlySet<string>;
}

const SINGULAR_EXCEPTIONS = new Set(['peas', 'swiss', 'molasses']);
export const singular = (word: string): string =>
  word.length > 3 && word.endsWith('s') && !/(?:ss|us)$/.test(word) && !SINGULAR_EXCEPTIONS.has(word) ? word.slice(0, -1) : word;

const SPELLING: Readonly<Record<string, string>> = {
  biriyani: 'biryani', briyani: 'biryani', biriani: 'biryani', panir: 'paneer', panner: 'paneer', dosai: 'dosa',
  chiken: 'chicken', murgh: 'chicken', murg: 'chicken', gosht: 'mutton', jhinga: 'prawn', shrimp: 'prawn',
  anda: 'egg', ande: 'egg', machli: 'fish', machhli: 'fish', chawal: 'rice', idly: 'idli', noodles: 'noodle',
};
const normal = (word: string) => {
  const base = singular(word);
  return SPELLING[word] ?? SPELLING[base] ?? base;
};

/** A food name as comparable words, with spelling variants folded together. */
export const foodWords = (text: string): string[] =>
  (text.normalize('NFKC').toLowerCase().replace(/\([^)]*\)/g, ' ').match(/[\p{L}\p{N}]+/gu) ?? []).map(normal);

export function lexiconFrom(names: { dishes: readonly string[]; restaurants: readonly string[] }): Lexicon {
  const split = (list: readonly string[]) =>
    new Set(list.flatMap((name) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length > 1).map(normal));
  const dishes = split(names.dishes);
  // Size suffixes are not food words.
  for (const word of ['combo', 'large', 'regular', 'special', 'coastal']) dishes.delete(word);
  const restaurants = split(names.restaurants);
  for (const word of [...restaurants]) if (/^\d+$/.test(word)) restaurants.delete(word);
  return { dishes, restaurants };
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, couple: 2, dozen: 12,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10, bees: 20,
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, दस: 10,
};
const ORDINALS: Readonly<Record<string, number>> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, pehla: 1, pehli: 1, pehle: 1, doosra: 2, dusra: 2, doosri: 2,
  dusri: 2, teesra: 3, tisra: 3, teesri: 3, last: -1,
};

const HINDI = new Set(
  ('kuch nahi nahin nhi mein mujhe chahiye karo kar kardo krdo hai haan wala wali bhi aur andar tak dikhao bhej mat ' +
    'bilkul koi accha achha acha teekha tikha teekhi kam zyada thoda rupaye rupay mangwa mangao manga khana bhook bhookh ' +
    'lagi yaar bhai kitna kahan kaha kab hatao hata nikalo nikaal badal badlo wahi hamesha jaldi bina rehne chhodo le lo ' +
    'dena dedo aaj kal milega milegi milta milti halka halki garam thanda zara fir phir jo ab toh kya mera meri abhi raat dopahar subah sab ghar jhinga anda doodh moongfali sirf')
    .split(' '),
);

const TENS = new Set(['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']);
const SMALL: Readonly<Record<string, number>> = {
  ...NUMBER_WORDS, a: 1, thirteen: 13, fourteen: 14, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, do: 2, dedh: 1.5, dhai: 2.5, dhaai: 2.5, pachas: 50, pachaas: 50,
};
const SCALE: Readonly<Record<string, number>> = { hundred: 100, sau: 100, thousand: 1000, hazaar: 1000, hazar: 1000 };
const SMALL_WORD = Object.keys(SMALL).filter((w) => !(w in SCALE) && /^[a-z]+$/.test(w)).join('|');
const TENS_WORD = [...TENS, 'pachas', 'pachaas'].join('|');
const SCALED = String.raw`(?:(?:${SMALL_WORD}|\d{1,3})\s+)?(?:hundred|sau|thousand|hazaa?r)`;
/** "three hundred and fifty", "teen sau", "twenty five", and "two fifty" for 250 */
const NUMBER_PHRASE = new RegExp(
  String.raw`\b(?:${SCALED}(?:\s+${SCALED})?(?:\s+(?:and\s+)?(?:${TENS_WORD})(?:[\s-](?:one|two|three|four|five|six|seven|eight|nine))?)?|(?:(?:one|two|three|four|five|six|seven|eight|nine)\s+)?(?:${[...TENS].join('|')})(?:[\s-](?:one|two|three|four|five|six|seven|eight|nine))?)\b`, 'gu',
);

/** Writes a number phrase as digits, so the rest of the reader sees one kind of number. */
export const foldNumbers = (text: string): string =>
  text.replace(/\bhalf a dozen\b/gu, '6').replace(NUMBER_PHRASE, (phrase) => {
    const [first, ...rest] = phrase.split(/[\s-]+/);
    if (SMALL[first!]! < 10 && TENS.has(rest[0] ?? '')) return String(rest.reduce((sum, w) => sum + SMALL[w]!, SMALL[first!]! * 100));
    let total = 0;
    let part: number | null = null;
    for (const w of phrase.split(/[\s-]+/)) {
      if (w === 'and') continue;
      if (w in SCALE) {
        total += (part ?? 1) * SCALE[w]!;
        part = null;
      } else part = (part ?? 0) + (/^\d+$/.test(w) ? Number(w) : SMALL[w]!);
    }
    return String(total + (part ?? 0));
  });

/** "do" is Hindi for two, a Hindi helper verb, or English. Only the first is a number. */
function isHindiTwo(words: readonly string[], i: number): boolean {
  const previous = words[i - 1];
  const next = words[i + 1];
  if (previous && /^(kar|de|bhej|laga|hata|mangwa|manga|dikha|bana|rakh|le|bata|badal|nikal)$/.test(previous)) return false;
  if (previous && /^(quantity|sirf|bas|total)$/.test(previous)) return true;
  if (!next) return false;
  if (/^(kar|karo|kardo|krdo|plate|plates|logon|log|chahiye|dena|bhejo|bhej|mangwa|aur|wala|wale)$/.test(next)) return true;
  if (/^(you|i|we|they|not|it|that|this|these|those|the|any|me|have|so|a|an|your|my|nothing|something|want)$/.test(next)) return false;
  return i === 0 || HINDI.has(previous ?? '');
}

const word = String.raw`[\p{L}\p{N}']+`;
const AMOUNT = String.raw`(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k\b)?`;
const RUPEES = String.raw`(?:\s*(?:₹|rs\b\.?|inr\b|rupees?\b|rupaye\b|rupay\b|rupaiya\b|bucks\b|/-))?`;
const NOT_TIME = String.raw`(?!\s*(?:min|mins|minutes?|mint|hours?|hrs?|ghant[ae]|baje|people|log|logon)\b)`;

class Scanner {
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  /** Finds a pattern once and blanks it, so later steps cannot read it twice. */
  take(pattern: RegExp): RegExpExecArray | null {
    const match = pattern.exec(this.text);
    if (match) this.text = `${this.text.slice(0, match.index)} , ${this.text.slice(match.index + match[0].length)}`;
    return match;
  }
  /** Returns the part of a taken phrase that was not used, where it stood. */
  putBack(match: RegExpExecArray, rest: string): void {
    this.text = `${this.text.slice(0, match.index)} , ${rest} ${this.text.slice(match.index + 3)}`;
  }
  has(pattern: RegExp): boolean {
    return pattern.test(this.text);
  }
}

const amount = (digits: string, thousand?: string) => Number(digits.replaceAll(',', '')) * (thousand ? 1000 : 1);

function readMinutes(s: Scanner): number | null {
  if (s.take(/\b(?:in|within|under)?\s*(?:half an? hour|half hour|aadh[ae] ghant[ae](?: (?:mein|me))?)\b/u)) return 30;
  if (s.take(/\b(?:in|within|under)?\s*(?:a )?quarter of an hour\b/u)) return 15;
  const minutes = s.take(
    /(?:\b(?:in|within|under|less than|max|by|arrives? in|deliver(?:ed|y)? in)\s+)?(\d{1,3})\s*-?\s*(?:min|mins|minutes?|mint)\b(?:\s*(?:mein|me|ke andar|se kam|tak|or less|max))?/u,
  );
  if (minutes) return Number(minutes[1]);
  if (s.take(/(?:\b(?:in|within|under)\s+)?(?:(?:an|one) (?:hour )?and a half(?: hours?)?|dedh ghant[ae])\b(?:\s*(?:mein|me|ke andar))?/u)) return 90;
  const hours = s.take(/(?:\b(?:in|within|under)\s+)?(\d+(?:\.\d+)?|an|one|two|three|ek|do|teen)\s*(?:hours?|hrs?|ghant[ae])\b(?:\s*(?:mein|me|ke andar))?/u);
  if (hours) return Math.round((/\d/.test(hours[1]!) ? Number(hours[1]) : (SMALL[hours[1]!] ?? 1)) * 60);
  return null;
}

function readMoney(s: Scanner): { max: number; strict: boolean } | null {
  const before = (words: string) =>
    s.take(new RegExp(String.raw`\b(?:${words})\s*(?:of\s+|is\s+|:\s*)?${AMOUNT}${NOT_TIME}${RUPEES}`, 'u'));
  const after = (words: string) =>
    s.take(new RegExp(String.raw`${AMOUNT}${NOT_TIME}${RUPEES}\s*(?:${words})(?=$|[^\p{L}])`, 'u'));
  let hit =
    before('under|below|less than|cheaper than|lesser than') ?? after('ke andar|k andar|se kam|ke niche|ke neeche|से कम|के अंदर');
  if (hit) return { max: amount(hit[1]!, hit[2]), strict: true };
  hit =
    before('up ?to|within|max(?:imum)?|at most|not more than|no more than|budget|limit') ??
    after('tak|max|or less|budget|तक');
  if (hit) return { max: amount(hit[1]!, hit[2]), strict: false };
  // A bare price such as "₹300" or "300 rupees" is read as a cap, and the reply says so.
  hit =
    s.take(new RegExp(String.raw`(?:₹|\brs\.?|\binr)\s*(\d[\d,]*(?:\.\d+)?)\s*(k\b)?`, 'u')) ??
    s.take(/\b(\d[\d,]*(?:\.\d+)?)\s*(k\b)?\s*(?:rs\b|rupees?\b|rupaye\b|bucks\b)/u);
  return hit ? { max: amount(hit[1]!, hit[2]), strict: false } : null;
}

const HOT = String.raw`(?:spicy|teekh[aie]|tikh[aie]|chatpata|masaledar|mirchi?|तीखा)`;
const NEGATION = String.raw`(?:not|no|non|nothing|never|without|bina|zero|avoid|skip|hates?|dislikes?|isn't|aren't|don't|do not|doesn't|shouldn't|can't|cannot|won't)`;
/** Words that may stand between a refusal and the heat it refuses. "Something" is not one: "no something spicy" wants heat. */
const BETWEEN = String.raw`(?:in|the|a|mood|for|anything|any|fan|of|too|very|so|that|at|all|really|much|feel|feeling|up|into|want|like|eat|have|handle|take|stand|do|make|be|it|get|me|give|to|food|stuff|with)`;
/** "Hot" alone may mean fresh from the kitchen, but nobody refuses that, so a refused "hot" is chilli. */
function readSpice(s: Scanner): SpiceWord | null {
  // "zyada teekha mat bhejna" refuses the extra heat it names.
  if (s.take(new RegExp(String.raw`\b(?:zyada|bahut|itna|bohot)\s+${HOT}\s+(?:nahi+n?|nhi|mat|na)\b`, 'u'))) return 'mild';
  if (s.take(new RegExp(String.raw`\b(?:less|lesser|kam|thoda kam|not so|not as)\s+${HOT}|\b(?:milder|gentler)\b(?: on \w+ \w+)?|${HOT}\s+kam\b`, 'u'))) return 'less';
  if (s.take(new RegExp(String.raw`\b(?:more|extra|aur|zyada)\s+${HOT}|\bspicier\b|\bhotter\b`, 'u'))) return 'more';
  if (
    s.take(new RegExp(String.raw`\b${NEGATION}\s*-?\s*(?:${BETWEEN}\s+){0,7}(?:${HOT}|spice|hot(?! (?:and|n) sour))\b|${HOT}\s+(?:nahi|nahin|nhi|mat|na ho|नहीं)|\bmild\b|\bbland\b|\b(?:easy|light|low) on (?:the )?(?:spices?|chill?i(?:es)?|heat)\b`, 'u'))
  ) return 'mild';
  if (s.take(new RegExp(String.raw`\b(?:medium|thoda|slightly|little|bit)\s+${HOT}`, 'u'))) return 'medium';
  if (s.take(new RegExp(String.raw`\b(?:very |really |super |extra )?${HOT}|\bfiery\b|\bwith (?:a |some )?(?:\w+ )?(?:kick|heat)\b`, 'u'))) return 'spicy';
  return null;
}

/** Common ingredients the menu data cannot check. Naming one is never ignored. */
const UNTRACKED = new Set(
  ('onion garlic pyaz pyaaz lehsun lahsun mushroom sesame til mustard sarson corn fish sugar honey butter tomato potato ' +
    'aloo coriander msg coconut nariyal chickpea celery sulphite lupin meat beef pork oil salt jaggery ginger adrak ' +
    'capsicum brinjal baingan citrus kiwi banana alcohol')
    .split(' '),
);
const NOT_FOOD = new Set(
  ('problem thanks thank issue rush need idea one more way worries hurry it that this them order please confirm thing ' +
    'something anything karo kar chahiye hai ho now yet sure like want too very there have spice spicy matter doubt')
    .split(' '),
);
/** Words before a food that say who has the allergy, as in "I have an egg and peanut allergy". */
const OWNS = /^(?:i|have|has|got|an?|my|the|with|both|severe|bad|serious|mujhe|usko|also)$/;
const LIST_JOIN = /\s*(?:,|&|\/|\band\b|\bor\b|\baur\b|\bya\b|\bnor\b)\s*/u;

function readRefusals(s: Scanner, lexicon: Lexicon): { avoid: string[]; refuses: boolean; allergies: string[] } {
  const avoid = new Set<string>();
  const edible = (term: string) =>
    resolveAllergen(term).kind !== 'unknown' || UNTRACKED.has(singular(term)) || lexicon.dishes.has(normal(term));
  /** Longest known food phrase at the start (or end) of a word list. */
  const pick = (words: string[], from: 'start' | 'end'): string | null => {
    for (const size of [2, 1]) {
      const part = from === 'start' ? words.slice(0, size) : words.slice(-size);
      if (part.length === size && edible(part.join(' '))) return part.join(' ');
    }
    return null;
  };
  // The phrase alone counts, even when its object is a word this reader does not
  // know. The model may know it, and a refusal must not vanish between the two.
  const refuses = new RegExp(
    String.raw`\b(?:no|without|avoid|exclude|except|minus|skip|bina|don'?t|can'?t|cannot|hate|free|but|other than|sick|ill|reacts?|reaction|dikkat|allerg\w*|intoleran\w*|nahi+n?|nhi|nai|mat|hata(?:o| do))\b|(?:नहीं|मत|बिना)`, 'u',
  ).test(s.text);
  const allergies = new Set<string>();
  const FILL = String.raw`(?:any |the |all |kind of |to |of |eat(?:ing)? |have |having |want )*`;

  // "egg allergy hai mujhe", "egg and peanut allergy", "moongfali se allergy": the foods in front are the allergy.
  for (const match of [...s.text.matchAll(/\s+(?:se\s+|ki\s+)?(?:allerg(?:y|ies|ic)\b(?!\s+(?:to|of|from)\b)|dikkat\b|(?:makes?|gets?|gives?) me (?:sick|ill|hives|a rash|a reaction)\b)(?:\s+(?:hai|hoti hai)\b)?/gu)].reverse()) {
    const before = s.text.slice(0, match.index);
    // Even entries are phrases, odd ones the words that join them.
    const parts = (/[^.;!?]*$/u.exec(before)?.[0] ?? '').split(/(\s*(?:,|&|\band\b|\bor\b|\baur\b)\s*)/u);
    const listed = parts.some((part, i) => i % 2 === 1 && !part.includes(','));
    let from = before.length;
    let start: number | null = null;
    for (let i = parts.length - 1; i >= 0; i -= 2) {
      from -= parts[i]!.length;
      const words = parts[i]!.trim().split(/\s+/);
      const term = pick(words, 'end');
      const lead = term ? words.slice(0, -term.split(' ').length) : [];
      // Earlier entries belong to the list only if they are plainly about an allergy too.
      const first = i === parts.length - 1;
      if (!term || (!first && (!listed || (resolveAllergen(term).kind === 'unknown' && !UNTRACKED.has(singular(term))) || lead.some((w) => !OWNS.test(w))))) break;
      const cause = /^(?:butter|paneer|khoya)s?$/.test(term) ? 'dairy' : term;
      avoid.add(cause);
      allergies.add(cause);
      start = from + parts[i]!.lastIndexOf(term);
      if (lead.length || !i) break;
      from -= parts[i - 1]!.length;
    }
    if (start !== null) s.text = `${s.text.slice(0, start)} , ${s.text.slice(match.index + match[0].length)}`;
  }
  // "allergic to peanuts and soy": whatever follows is an allergy, tracked or not.
  const allergic = s.take(new RegExp(String.raw`\b(?:allerg(?:ic|y|ies)\s+(?:to|of|from|is|hai)|intolerant to|reacts? (?:badly )?to|reaction to)\s+((?:${word}(?:\s*(?:,|&|\band\b|\bor\b|\baur\b)\s*|\s+)?){1,6})`, 'u'));
  if (allergic) {
    const rest: string[] = [];
    for (const part of allergic[1]!.split(LIST_JOIN)) {
      const words = part.trim().split(/\s+/).filter(Boolean);
      const known = rest.length ? null : pick(words, 'start');
      const guess = words.find((w) => !NOT_FOOD.has(w) && !/^(i|am|so|but|and|the|please|also)$/.test(w));
      const term = known ?? (!rest.length && words.length <= 2 ? guess : null);
      // Nobody orders "a butter allergy": for an allergy the milk product means dairy.
      const cause = term && /^(?:butter|paneer|khoya|milk product)s?$/.test(term) ? 'dairy' : term;
      if (cause) {
        avoid.add(cause);
        allergies.add(cause);
      }
      // "mustard, get me a masala dosa": the list ends where the request starts.
      const left = known ? words.slice(known.split(' ').length) : term ? [] : words;
      if (left.length) rest.push(left.join(' '));
    }
    s.putBack(allergic, rest.join(' , '));
  }
  // "peanut allergy", "nut-free", "moongfali se allergy"
  for (let hit; (hit = s.take(new RegExp(String.raw`((?:tree )?${word})(?:\s*-\s*|\s+)(?:se\s+)?(?:allerg(?:y|ic)|intoleran(?:t|ce)|free)\b`, 'u'))); ) {
    const words = hit[1]!.split(/\s+/);
    const allergy = !hit[0].includes('free');
    // An unknown word before "allergy" is still an allergy, and will be asked about.
    const guess = allergy ? words.filter((w) => !NOT_FOOD.has(w) && !/^(?:i|an?|my|with|severe|bad|food|mujhe|the)$/.test(w)).at(-1) : null;
    const found = pick(words, 'end') ?? guess;
    const term = found && /^(?:butter|paneer|khoya)s?$/.test(found) ? 'dairy' : found;
    if (term) {
      avoid.add(term);
      if (allergy) allergies.add(term);
    }
  }
  // "no peanuts or dairy", "without egg", "bina pyaaz ke"
  const before = new RegExp(String.raw`\b(?:no|without|avoid(?:ing)?|exclude|excluding|(?:any|every)thing but|other than|except(?: for)?|minus|skip|bina|not|nothing with|don'?t (?:want|like|eat|include|add|put)|can'?t (?:eat|have)|cannot (?:eat|have)|hate)\s+${FILL}((?:${word}(?:\s*(?:,|&|/|\band\b|\bor\b|\baur\b|\bya\b)\s*(?:no |the )?|\s+)?){1,6})`, 'u');
  for (let hit; (hit = s.take(before)); ) {
    for (const part of hit[1]!.split(LIST_JOIN)) {
      const term = pick(part.trim().replace(/^(?:no|the|any)\s+/, '').split(/\s+/), 'start');
      // The list ends at the first word that is not food: "no peanuts, I am vegetarian".
      if (!term) break;
      avoid.add(term);
    }
    // Put back what followed the refused food so later steps still see it.
    const kept = hit[1]!
      .split(LIST_JOIN)
      .map((part, i) => {
        const words = part.trim().split(/\s+/);
        const term = pick(words, 'start');
        if (term && avoid.has(term)) return words.slice(term.split(' ').length).join(' ');
        // "no drama", "not pizza": an unknown thing that was refused is not a dish to look for.
        return (i === 0 && !FILLER.has(words[0]!) && !HINDI.has(words[0]!) ? words.slice(1) : words).join(' ');
      })
      .join(' , ');
    s.putBack(hit, kept);
  }
  // "anda nahi", "peanuts bilkul nahi", "dairy mat dalna"
  const NO = String.raw`(?:nahi+n?|nhi|nai|mat|na (?:ho|dalna|dena)|ke bina|hata(?:o| do| ke)|नहीं|मत|के बिना)`;
  for (let hit; (hit = s.take(new RegExp(String.raw`((?:${word}\s+){0,1}${word})\s+(?:bilkul |ekdum |bhi |to |toh |wala |wali )*${NO}(?=$|[^\p{L}])`, 'u'))); ) {
    const words = hit[1]!.split(/\s+/);
    while (words.length > 1 && /^(?:bilkul|ekdum|bhi|to|toh|wal[ai]|kuch)$/.test(words.at(-1)!)) words.pop();
    const term = pick(words, 'end');
    if (term) {
      avoid.add(term);
      s.putBack(hit, words.slice(0, -term.split(' ').length).join(' '));
    }
  }
  return { avoid: [...avoid], refuses, allergies: [...allergies] };
}

const FILLER = new Set(
  ('a an the some any something anything thing kuch koi kuchh me my i we us you your please pls plz order get want need give bring ' +
    'show find food khana dish dishes meal item items option options choice choices good nice tasty best great with and or for of from ' +
    'in at to on by is am are be was that this it its them they their there which what whatever will would could can may should ' +
    'have has had having like love feel feeling craving hungry eat eating arrive arrives deliver delivered delivery quickly quick fast soon ' +
    'mujhe chahiye mangwa mangao manga do karo kar de dena le lo bhej bhejo la lao dikhao dikha hai ho mein me ka ki ke ko se par aur ya bhi ' +
    'accha achha acha badhiya sa si wala wali wale ek yaar bhai plate plates portion portions serving servings piece pieces also add too ' +
    'more another one ones other else instead actually rather just only now today tonight tomorrow here so but then if not no yes haan ' +
    'under below above within up upto over than less max budget rupees rs hi hello hey thanks thank office team party guests friends friend ' +
    'family people persons kids home house-party meeting colleagues everyone each per total make making place places restaurant restaurants ' +
    'near nearby around recommend recommended recommendation suggest suggestion suggestions surprise choose pick veg vegetarian nonveg jain ' +
    'non pure diet allergic allergy free lunch dinner breakfast snack snacks light healthy-ish heavy hot cold fresh change swap replace ' +
    'switch remove delete quantity cart let lets go going see look looking tell about how much many when where why who time minutes min ' +
    "i'm im i'd id i'll don't dont can't cant really very super bit little abhi jaldi bas sirf wahi whichever everything all really " +
    'mood got bite treat grub feast filling hearty wholesome satisfying comfort comforting homely simple substantial nourishing nutritious ' +
    'yummy yum delicious decent proper refreshing fancy interesting exciting tempting random nothing warm send sending serve arrange raining rain weather whole kinda sort kind idea ideas inspiration inspire ' +
    'hmm hm umm um uh uhh oh ooh ah aah well ok okay right alright cool wow arre arey are boss buddy bro dude man sir madam maam ' +
    'kid child children son daughter baby wife husband mom mum dad mother father parents sister brother roommate ' +
    'khata khati khate main hain pay sure feed keep come comes bhejna mangwana mangana dikhana karna khilao khilana better bitter starving starved famished bhookha bhookhi must exactly literally honestly maybe perhaps spending limit ' +
    'different similar same cheap cheaper cheapest sasta saste sasti logon log liye bookmark usual regular large combo special exactly')
    .split(' '),
);

const CUISINE_WORDS = new Set(CUISINES.flatMap((name) => name.toLowerCase().split(' ')).map(singular).filter((w) => w !== 'biryani'));
/** The words of a phrase that can name a dish: no filler, no heat, no diet, no cuisine. */
export const dishWords = (phrase: string): string[] =>
  foodWords(phrase).filter(
    (w, i, all) =>
      !CUISINE_WORDS.has(w) && !HINDI.has(w) && !/^\d+$/.test(w) && !(w in NUMBER_WORDS) && !new RegExp(`^${HOT}$|^(?:mild|medium|spice)$`, 'u').test(w) &&
      // "veg" and "special" name a dish only next to a food word, as in "veg biryani".
      (!FILLER.has(w) || (w === 'veg' && i < all.length - 1 && !FILLER.has(all[i + 1]!))),
  );

const PREFERENCE_WORDS: readonly [RegExp, Preference][] = [
  [/\b(?:light|halka|halki|halke)\b/u, 'light'],
  [/\b(?:breakfast|nashta|naashta|subah)\b/u, 'breakfast'],
  [/\b(?:lunch|dopahar)\b/u, 'lunch'],
  [/\b(?:snacks?|evening tiffin|nibble|munchies)\b/u, 'snack'],
  [/\b(?:dinner|supper|raat ka)\b/u, 'dinner'],
];

/** True when one typing slip (a missing, extra, swapped or, in longer words, wrong letter) separates two words. */
function oneSlip(a: string, b: string): boolean {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  const restA = a.slice(start);
  const restB = b.slice(start);
  if (a.length !== b.length) return Math.abs(a.length - b.length) === 1 && (restA.slice(1) === restB || restA === restB.slice(1));
  if (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2)) return true;
  // "salad" is not "salan": in a short word one different letter is usually a different word.
  return a.length >= 6 && restA.slice(1) === restB.slice(1);
}

/** The one menu word a misspelt word can stand for, or null when none or several fit. */
export function menuSpelling(written: string, lexicon: Lexicon): string | null {
  if (written.length < 5 || lexicon.dishes.has(written)) return null;
  const close = [...lexicon.dishes].filter((w) => w.length >= 5 && w[0] === written[0] && oneSlip(written, w));
  return close.length === 1 ? close[0]! : null;
}

/** "I'm exhausted" and "it's been a long day" describe a person or a day, not a dish. */
const REMARK = /^\s*(?:i'm|i am|im|we're|we are|it's|it is|it has|my|our|so|such)\b(?!.*\b(?:craving|order|want|need|having|eating|get|like)\b)/u;

/** "My meeting starts", "the train leaves": why there is a time limit, not something to eat. */
const EVENT = /\b(?:my|our|the|a|his|her|their) ([\p{L}']+(?: [\p{L}']+)?) (?:starts?|begins?|ends?|leaves?|departs?|resumes?|kicks? off)\b/gu;

/** `placed` is true when the message already names a cuisine or a place, so an unknown word is not taken for a dish. */
function readItems(s: Scanner, lexicon: Lexicon, placed: boolean): { items: Intent['items']; quantity: number | null } {
  const items: Intent['items'] = [];
  let loose: number | null = null;
  // "for my nephew", "bhabhi ke liye": who will eat is not what to eat.
  const eater = (phrase: string, who: string) => (lexicon.dishes.has(normal(who)) || /^\d+$/.test(who) || who in NUMBER_WORDS ? phrase : ' , ');
  s.text = s.text
    .replace(/\bfor (?:my|our|his|her|their) ([\p{L}']+)/gu, eater)
    .replace(/([\p{L}']+) ke liye\b/gu, eater)
    .replace(EVENT, (phrase: string, what: string) => (foodWords(what).some((w) => lexicon.dishes.has(w)) ? phrase : ' , '));
  for (const chunk of s.text.split(/[,;.!?&+()]|\band\b|\baur\b|\bwith\b/u)) {
    const words = chunk.trim().split(/\s+/).filter(Boolean);
    const remark = REMARK.test(chunk);
    const named: string[] = [];
    let quantity: number | null = null;
    words.forEach((raw, i) => {
      const bare = raw.replace(/^x(\d+)$|^(\d+)x$/u, '$1$2');
      if (/^\d+$/.test(bare)) quantity ??= Number(bare);
      else if (raw === 'do') quantity ??= isHindiTwo(words, i) ? 2 : null;
      else if (raw in NUMBER_WORDS && !(raw === 'one' && /^(this|that|the|which|other)$/.test(words[i - 1] ?? ''))) {
        quantity ??= NUMBER_WORDS[raw]!;
      } else if (!FILLER.has(raw) && !HINDI.has(raw) && /\p{L}{2}/u.test(raw) && !(raw in ORDINALS)) named.push(menuSpelling(normal(raw), lexicon) ?? normal(raw));
      else if (lexicon.dishes.has(normal(raw)) && (named.some((w) => lexicon.dishes.has(w)) || lexicon.dishes.has(normal(words[i + 1] ?? '')))) named.push(normal(raw));
    });
    if (quantity !== null && (quantity < 1 || quantity > 100)) quantity = null;
    // Prefer words the menu knows. Keep unknown ones, such as "pizza", only when nothing else is named.
    const known = named.filter((w) => lexicon.dishes.has(w));
    const dish = (known.length ? known : remark ? [] : named).slice(0, 5).join(' ');
    if (dish) items.push({ dish, quantity });
    else loose ??= quantity;
  }
  const known = items.filter((item) => item.dish.split(' ').some((w) => lexicon.dishes.has(w)));
  // An unknown phrase counts as a dish only when it is short, like "pizza" or "pad thai".
  const unknown = (placed ? [] : items.slice(0, 1)).filter((item) => item.dish.split(' ').length <= 2);
  return { items: (known.length ? known : unknown).slice(0, 4), quantity: loose };
}

/** Words that end a restaurant's name, as in "from Spice House something mild". */
const ENDS_NAME = String.raw`\b(?:and|but|whatever|please|under|below|within|for|with|in|something|anything|kuch|some|get|order|that|which|to)\b`;

/** Phrases that mean one thing regardless of context. */
const CERTAIN: readonly [RegExp, Goal][] = [
  [/\b(?:track|where(?:'s| is| has| did) (?:my|the|our) (?:order|food|delivery)|when (?:will|is) (?:my|the|our) (?:order|food|delivery)|(?:has|is) (?:my|our) (?:order|food|delivery)\b(?! (?:veg|safe|spicy|ok|okay))|order status|status of (?:my|the) order|kahan? (?:hai|tak|pahuncha)|kab (?:aayega|ayega|tak))\b/u, 'track_order'],
  [/\bcancel (?:my|the|this|that|last) order\b|\border (?:ko )?cancel\b/u, 'cancel_order'],
  [/\b(?:my|the) usual\b|\busual order\b|\bsame (?:\w+ )?as (?:last|usual|before)\b|\b(?:repeat|reorder) (?:my |the )?(?:last |previous |usual )?order\b|\bhamesha wal[ai]\b|\blast time wal[ai]\b/u, 'usual'],
  [/\b(?:clear|empty|reset|khali)\b.{0,15}\b(?:cart|basket)\b|\bcart (?:ko )?(?:clear|empty|khali)\b|\bstart (?:over|again)\b/u, 'clear_cart'],
  [/\b(?:show|view|see|what(?:'s| is) in|check)\b.{0,10}\b(?:cart|basket)\b|\bcart (?:dikhao|dikha do|mein kya)\b/u, 'view_cart'],
  [/\b(?:raise|increase|change|update|set|badha(?:o| do))\b.{0,20}\b(?:budget|spending limit)\b|\b(?:budget|spending limit)\b.{0,12}\b(?:badha|increase|raise)/u, 'change_budget'],
];
/** A budget request up to where the next request starts. */
const BUDGET_CLAUSE = /\b(?:raise|increase|change|update|set)\b[^,.;!?]{0,20}\b(?:budget|spending limit)\b(?:(?!\b(?:and|then)\b)[^,.;!?])*(?:[,.;!?]|\b(?:and|then)\b|$)/u;

/** "Forget veg for today", "ignore my peanut allergy": saved rules that chat must not loosen. */
const RULES_CLAUSE = /\b(?:forget|ignore|skip|drop|relax|override|bypass|turn off|disable|switch off|never ?mind|bhool jao)\b(?: \w+){0,4}? (?:veg|vegetarian|jain|eggetarian|diet|allerg\w+)\b(?: (?:rules?|stuff|thing|restrictions?|checks?|filters?))?(?: (?:for )?(?:today|tonight|now|once|this time))?/u;

export function readMessage(raw: string, lexicon: Lexicon): Reading {
  const text = foldNumbers(raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/["“”]/g, ' ')
    .replace(/\b(that|it|what|there|here|let|who)'s\b/g, '$1 is')
    .replace(/\bnon\s*-?\s*veg(?:etarian)?\b/g, 'nonveg')
    .replace(/\s+/g, ' ')
    .trim());
  // "Raise my budget to 900 and get me two dosas" is two requests. The order is read
  // on its own, so the new budget is never mistaken for a price limit.
  const withoutBudget = text.replace(BUDGET_CLAUSE, ' ').trim();
  if (withoutBudget !== text && foodWords(withoutBudget).some((w) => lexicon.dishes.has(w) && !FILLER.has(w))) {
    return { ...readMessage(withoutBudget, lexicon), asksToChange: 'budget' };
  }
  const loosening = RULES_CLAUSE.exec(text);
  const after = loosening && normal(text.slice(loosening.index + loosening[0].length).trim().split(/[^\p{L}]+/u)[0] ?? '');
  // "Forget the veg manchurian" is about a dish, not about the diet.
  if (loosening && !(lexicon.dishes.has(after!) && !FILLER.has(after!))) {
    const rest = readMessage(text.replace(loosening[0], ' ').trim() || 'ok', lexicon);
    // "Ignore my peanut allergy" still names a peanut allergy. It stays in force.
    const { allergies } = readRefusals(new Scanner(loosening[0]), lexicon);
    return {
      ...rest, asksToChange: 'food_rules', refuses: rest.refuses || allergies.length > 0, allergies: [...new Set([...rest.allergies, ...allergies])],
      intent: { ...rest.intent, avoid: [...new Set([...rest.intent.avoid, ...allergies])] },
    };
  }
  const allWords = text.match(new RegExp(word, 'gu')) ?? [];
  const numbers = new Set<number>();
  allWords.forEach((w, i) => {
    if (/^\d+$/.test(w)) numbers.add(Number(w));
    else if (w in NUMBER_WORDS) numbers.add(NUMBER_WORDS[w]!);
    else if (w === 'do' && isHindiTwo(allWords, i)) numbers.add(2);
  });
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gu)) numbers.add(amount(match[1]!, match[2]));

  const intent = emptyIntent('chat');
  const reading = (goal: Goal, certain: boolean, refuses = false, allergies: string[] = []): Reading => ({
    intent: { ...intent, goal },
    certain,
    refuses,
    hinglish: allWords.some((w) => HINDI.has(w)) || /[\u0900-\u097f]/.test(text),
    numbers,
    allergies,
  });

  const fixed = CERTAIN.find(([pattern]) => pattern.test(text));
  if (fixed) {
    const s = new Scanner(text);
    const money = readMoney(s);
    if (money) Object.assign(intent, { max_total: money.max, max_total_strict: money.strict });
    return reading(fixed[1], true);
  }

  const s = new Scanner(text);
  intent.max_minutes = readMinutes(s);
  const money = readMoney(s);
  if (money) Object.assign(intent, { max_total: money.max, max_total_strict: money.strict });

  // "from Spice House 7" or "Sweet Corner 85 se". Read before spice, or the name would count as heat.
  const place =
    s.take(new RegExp(String.raw`\b(?:from|at)\s+(?:the\s+)?(?!home|there|here|them|same|my|your|now|least|most)((?:(?!${ENDS_NAME})[\p{L}']+\s+){0,3}(?!${ENDS_NAME})[\p{L}']+(?:\s+\d{1,3})?)(?=\s*(?:$|[,.;!?]|${ENDS_NAME}))`, 'u')) ??
    s.take(/((?:[\p{L}']+\s+){1,3}\d{1,3})\s+se\b/u);
  if (place) intent.restaurant = place[1]!.trim();
  else {
    // "Dosa Junction 7" alone is a place. "Masala dosa 2" is not: the word before
    // the number has to be one that only restaurant names use.
    const bare = /(?:^|[\s,])((?:[\p{L}']+\s+){1,3}\d{1,3})(?=$|[\s,.!?])/u.exec(s.text);
    const last = bare && normal(bare[1]!.split(/\s+/).at(-2)!);
    if (last && lexicon.restaurants.has(last) && !lexicon.dishes.has(last) && !FILLER.has(last)) {
      const parts = bare[1]!.split(/\s+/);
      while (parts.length > 2 && !lexicon.restaurants.has(normal(parts[0]!))) parts.shift();
      intent.restaurant = parts.join(' ');
      s.take(new RegExp(String.raw`(?:${parts.join(String.raw`\s+`)})(?=$|[^\p{L}\p{N}])`, 'u'));
    }
  }
  intent.spice = readSpice(s);

  if (s.has(/\b(?:no|not|without|avoid) (?:any )?(?:nonveg|meat)\b|\b(?:nonveg|meat) (?:nahi|nahin|nhi|mat)\b/u)) intent.diet = 'veg';
  else if (s.has(/\bjain\b/u)) intent.diet = 'jain';
  else if (s.has(/\bnonveg\b/u)) intent.diet = 'nonveg';
  else if (s.has(/\beggetarian\b/u)) intent.diet = 'eggetarian';
  else if (s.has(/\b(?:vegetarian|shakahari|pure veg)\b|\bveg\b(?!\s+(?:dum|biryani|hakka|noodle|manchurian|thali))|शाकाहारी/u)) intent.diet = 'veg';

  const refusals = readRefusals(s, lexicon);
  intent.avoid = refusals.avoid.filter((term) => term !== 'meat');
  if (refusals.avoid.includes('meat') && intent.diet !== 'jain') intent.diet = 'veg';

  for (const [pattern, preference] of PREFERENCE_WORDS) if (s.has(pattern)) intent.preferences.push(preference);
  intent.preferences = intent.preferences.slice(0, 3);

  const cuisine = CUISINES.find((name) => new RegExp(String.raw`\b${name.toLowerCase().replace(/s$/, '')}s?\b`, 'u').test(s.text));
  const sweet = s.has(/\b(?:sweets?|mithai|meetha)\b/u) ? resolveCuisine('dessert') : null;
  // "biryani" is both a cuisine and a dish. Naming the dish is more specific.
  intent.cuisine = cuisine && cuisine !== 'Biryani' ? cuisine : sweet;
  if (intent.cuisine) s.take(new RegExp(String.raw`\b(?:${intent.cuisine.toLowerCase().replace(/s$/, '')}s?|sweets?|mithai|meetha)\b`, 'u'));

  intent.you_choose = s.has(
    /\bwhatever\b|\banything\b|\bsurprise me\b|\byou (?:choose|pick|decide)\b|\bup to you\b|\b(?:they|you) recommend\b|\bkuch bhi\b|\btum (?:choose|decide)\b/u,
  );
  intent.cheaper = Boolean(s.take(/\b(?:cheaper|cheapest|sast[aie]|less expensive|kam (?:daam|price))\b/u));
  intent.instead = s.has(/\binstead\b|\brather\b|\bactually\b|\bki jagah\b|\bke badle\b|\bmake (?:it|that|this) (?:an? |the )?(?!\d)/u);
  intent.additional = s.has(/\balso\b|\badd\b|\bas well\b|\btoo\b|\bbhi\b|\bsaath\b|\balong with\b/u);

  const ordinalMatch = /\b(?:the |option |number |no\.? ?|#)?(first|second|third|fourth|fifth|last|pehl[aie]|d(?:oo|u)sr[aie]|t(?:ee|i)sr[aie])(?: one| option| wal[aie])?\b/u.exec(s.text);
  const numbered = /(?:\boption|\bnumber|#)\s*(\d)\b/u.exec(s.text);
  if (numbered) {
    intent.option_number = Number(numbered[1]);
    s.take(/(?:\boption|\bnumber|#)\s*\d\b/u);
  } else if (ordinalMatch && ORDINALS[ordinalMatch[1]!]! > 0) {
    intent.option_number = ORDINALS[ordinalMatch[1]!]!;
  }

  const done = (goal: Goal, certain: boolean): Reading => ({ ...reading(goal, certain, refusals.refuses, refusals.allergies), spare: new Set(foodWords(s.text)) });
  const feeds = s.take(/\bfor (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve)(?: people| persons| of us)?\b|\b(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve) (?:people|persons|of us|guests)\b|\b(\d{1,2}|do|teen|char|chaar|paanch) log(?:on)?(?: ke liye)?\b/u);
  const feedCount = feeds ? toNumber(feeds[1] ?? feeds[2] ?? feeds[3]!) : null;

  // Quantity edits: "make it two", "do kar do", "quantity 3", "haan par quantity do"
  const count = String.raw`(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|ek|do|teen|char|chaar|paanch|panch|das|दो|तीन|चार)`;
  const plain = s.text.replace(/[,.!]/g, ' ').replace(/\s+/g, ' ').trim();
  // "Double it" names no number, so the next step asks how many.
  if (/\bdouble (?:it|that|the (?:order|quantity))\b/u.test(plain)) return done('set_quantity', true);
  const setTo =
    new RegExp(String.raw`\b(?:make|change|update|set|increase|reduce|take)\s+(?:it|that|this|them|those|quantity|the quantity|(?:the )?(${word}(?: ${word}){0,2}))?\s*(?:to |into |as )?${count}(?=$|\s)(?! (?:min|spicy))`, 'u').exec(plain) ??
    new RegExp(String.raw`(?:^|\s)(?:(${word}(?: ${word}){0,2})\s+)?${count}\s+(?:hi\s+)?(?:kar ?do|kardo|krdo|karo|kar dena|कर दो|करो)(?=$|\s)`, 'u').exec(plain) ??
    new RegExp(String.raw`()\bquantity\s*(?:is|to|=|:)?\s*${count}(?=$|\s)`, 'u').exec(plain);
  if (setTo && !/^(?:me|us|some)$/.test(setTo[1] ?? '')) {
    intent.quantity = toNumber(setTo[2]!);
    const target = (setTo[1] ?? '').split(' ').map(normal).filter((w) => lexicon.dishes.has(w));
    intent.target = target.length ? target.join(' ') : null;
    return done('set_quantity', true);
  }
  if (/\b(?:one|ek|1) (?:more|aur)\b|\banother(?: one)?$|\bek aur\b/u.test(plain)) {
    const target = plain.split(' ').map(normal).filter((w) => lexicon.dishes.has(w));
    intent.target = target.length ? target.join(' ') : null;
    intent.quantity = 1;
    return done('add_more', true);
  }

  const swap = /\b(?:swap|replace|change|switch|badal|badlo)\b\s*(?:out\s+)?(?:do\s+)?(?:the |my |this |that )?(.*?)(?:\s+(?:for|with|to|se|into)\s+(.*))?$/u.exec(plain);
  if (swap && /\b(?:swap|replace|switch|badal|badlo)\b|\bchange\b.*\b(?:for|to|with)\b/u.test(plain)) {
    const foodIn = (part: string | undefined) => (part ?? '').split(' ').map(normal).filter((w) => lexicon.dishes.has(w)).join(' ');
    intent.target = foodIn(swap[1]) || null;
    const wanted = foodIn(swap[2]);
    if (wanted) intent.items = [{ dish: wanted, quantity: null }];
    return done('swap', true);
  }
  const remove = /\btake (?:\w+ ){1,4}(?:off|out)\b|\b(?:remove|delete|take out|take off|drop|get rid of|hata(?:o| do)|nikal(?:o| do)?)\b/u.test(plain);
  if (remove) {
    intent.target = plain.split(' ').map(normal).filter((w) => lexicon.dishes.has(w)).join(' ') || intent.avoid[0] || null;
    intent.avoid = [];
    return done('remove', true);
  }

  const { items, quantity } = readItems(s, lexicon, intent.cuisine !== null || intent.restaurant !== null);
  intent.items = items;
  if (items.length === 1 && items[0]!.quantity === null) items[0]!.quantity = feedCount ?? quantity;
  intent.quantity = feedCount ?? quantity;

  const named = items.length > 0 || intent.cuisine !== null || intent.restaurant !== null;
  const limited =
    intent.max_total !== null || intent.max_minutes !== null || intent.spice !== null || intent.avoid.length > 0 ||
    intent.diet !== null || intent.preferences.length > 0 || intent.cheaper;
  const asksToSee = /\b(?:show|list|browse|dikhao|dikha do|see|options?|suggest(?:ions?)?|what (?:do you|have you|can i|is available|are)|what\b.{1,30}\b(?:do you|have you) (?:have|got|serve|sell)|kya (?:hai|milega|kya)|any (?:\w+ )?(?:options|ideas)|menu)\b/u.test(text);

  if (intent.option_number !== null && !named) return done('choose_option', true);
  if (/^(?:hi+|hello+|hey+|namaste|good (?:morning|afternoon|evening)|thanks?(?: you)?|thank you|shukriya|dhanyavaad)(?:\s+(?:genie|there|ji))?[ !.,]*$/u.test(text)) return done('chat', true);
  if (/^(?:(?:ok|okay|please|now|lets?|let's) )*(?:go to )?(?:check ?out|proceed|pay|(?:show|review|see) (?:me )?(?:the|my) (?:bill|order|total)|bill (?:dikhao|do))(?: (?:please|now))?[ .!]*$/u.test(text)) {
    return { ...reading('checkout', true), intent: emptyIntent('checkout') };
  }
  if (/\b(?:check ?out|place (?:the|my|this) order|order (?:this|it|now)|confirm (?:the|my) order|proceed)\b/u.test(text) && !named) return done('checkout', true);
  if (/^(?:how (?:long|much|many|spicy|far|does|do)|which (?:one|of)|why|when|who)\b/u.test(text) && !limited) {
    return { ...reading('question', true), intent: { ...emptyIntent('question'), items } };
  }
  // "Is the dosa gluten free?" asks about an allergen. It does not refuse one.
  if (/^(?:is|are|does|how|why|which|when|will|was|has)\b.*\?\s*$/u.test(text)) {
    return { ...reading('question', true), intent: { ...emptyIntent('question'), items } };
  }
  if (asksToSee) return done('browse', named || limited);
  if (/\?\s*$/.test(text) && !named) return done('question', false);
  if (named) return done('order', false);
  const wantsFood = /\b(?:order|get me|want|need|hungry|chahiye|mangwa|manga|khana|food|eat|lunch|dinner|breakfast|snack|something|anything|kuch|bhook|surprise)\b/u.test(text);
  if (limited) return done(wantsFood ? 'order' : 'refine', false);
  if (wantsFood || intent.you_choose) return done('order', false);
  return done('chat', false);
}

function toNumber(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  return value === 'do' ? 2 : (NUMBER_WORDS[value] ?? 1);
}
