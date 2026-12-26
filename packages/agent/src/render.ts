import {
  ALLERGEN_LABELS, type Allergen, type CartView, DIET_LABELS, type Diet, type DishFacts, type PreviewResult, formatRupees,
} from '@twiggy/contracts';

/**
 * Every sentence with a fact in it is written here from tool results. The
 * model never writes prices, times, ingredients or order status.
 */
export type Locale = 'en' | 'hi';

const joinWords = (parts: readonly string[], last: string): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} ${last} ${parts.at(-1)}`;

export const allergenList = (allergens: readonly Allergen[], last = 'or'): string =>
  joinWords(allergens.map((allergen) => ALLERGEN_LABELS[allergen]), last);

export interface Limit {
  amount: number;
  strict: boolean;
}

/** Short proofs shown under a dish, straight from the tool result. */
export function evidence(
  dish: DishFacts,
  quantity: number,
  rules: { diet: Diet; allergens: readonly Allergen[]; limit: Limit },
): string[] {
  const facts = [dish.veg_type === 'veg' ? (rules.diet === 'jain' && dish.jain_friendly ? 'Jain-friendly' : 'Veg') : dish.veg_type === 'egg' ? 'Egg' : 'Non-veg'];
  if (rules.allergens.length) facts.push(`no ${allergenList(rules.allergens)} listed`);
  facts.push(`${formatRupees(dish.price * quantity)} of ${formatRupees(rules.limit.amount)}`);
  facts.push(`${dish.prep_minutes} min prep + ${dish.travel_minutes} min travel`);
  facts.push(`spice ${dish.spice_level}/5`);
  return facts;
}

export function cartEvidence(cart: Pick<PreviewResult, 'lines' | 'total' | 'prep_minutes' | 'travel_minutes'>, view: CartView): string[] {
  const { diet, exclude_allergens: avoided } = view.constraints;
  const types = new Set(cart.lines.map((line) => line.veg_type));
  const facts = [diet === 'jain' ? 'Jain-friendly' : types.has('nonveg') ? 'Non-veg' : types.has('egg') ? 'Egg' : 'Veg'];
  if (avoided.length) facts.push(`no ${allergenList(avoided)} listed`);
  facts.push(`${formatRupees(cart.total)} of ${formatRupees(view.spending_limit)}`);
  facts.push(`${cart.prep_minutes} min prep + ${cart.travel_minutes} min travel`);
  if (cart.lines.length === 1) facts.push(`spice ${cart.lines[0]!.spice_level}/5`);
  return facts;
}


type DishLine = { name: string; quantity: number };
const listLines = (lines: readonly DishLine[], last: string) =>
  joinWords(lines.map((line) => (line.quantity > 1 ? `${line.quantity} × ${line.name}` : line.name)), last);

export interface NoMatchFacts {
  what: string;
  city: string;
  /** Dishes matching the name before any rule, and the rule that removed them all. */
  considered: number;
  reason: 'missing' | 'allergen' | 'diet' | 'closed' | 'price' | 'time' | 'spice' | 'rules';
  allergens: readonly Allergen[];
  diet: Diet;
  limit: Limit;
  quantity: number;
  maxMinutes: number | null;
  nearest: { name: string; value: string } | null;
}

export const phrases = (locale: Locale) => {
  const hi = locale === 'hi';
  const limitWords = ({ amount, strict }: Limit) =>
    hi ? `${formatRupees(amount)} ${strict ? 'se kam' : 'tak'}` : `${strict ? 'under' : 'up to'} ${formatRupees(amount)}`;
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  return {
    looking: (what: string, rules: { limit: Limit | null; minutes: number | null; allergens: readonly Allergen[] }) => {
      const { limit, minutes, allergens } = rules;
      if (hi) {
        const parts = [
          limit && limitWords(limit),
          minutes && `${minutes} min ke andar`,
          allergens.length && `bina ${allergenList(allergens, 'ya')}`,
        ].filter(Boolean);
        return `${capital(what)} dhoondh raha hoon${parts.length ? `: ${parts.join(', ')}` : ''}. `;
      }
      const parts = [limit && limitWords(limit), minutes && `within ${minutes} min`, allergens.length && `with no listed ${allergenList(allergens)}`];
      return `Looking for ${[what, ...parts].filter(Boolean).join(' ')}. `;
    },
    proposal: (preview: PreviewResult, limit: Limit, capped: boolean, timed: string | null) => {
      const what = listLines(preview.lines, hi ? 'aur' : 'and');
      const time = `${preview.prep_minutes} min prep + ${preview.travel_minutes} min travel`;
      const budget = capped ? (hi ? `, aapki limit ${limitWords(limit)}` : `, and you asked for ${limitWords(limit)}`) : '';
      const clock = timed ? (hi ? ` ${capital(timed)} ka time hai, isliye usi hisaab se chuna.` : ` I ranked by what suits ${timed} right now.`) : '';
      return hi
        ? `${what} mil gaya, ${preview.restaurant.name} se. Total ${formatRupees(preview.total)}${budget}. Lagbhag ${preview.eta_minutes} min lagenge (${time}).${clock}`
        : `I found ${what} at ${preview.restaurant.name}. It comes to ${formatRupees(preview.total)}${budget}. It should take about ${preview.eta_minutes} min (${time}).${clock}`;
    },
    updated: (preview: PreviewResult) => {
      const what = listLines(preview.lines, hi ? 'aur' : 'and');
      return hi
        ? `Ho gaya. Ab cart mein ${what} hai, ${preview.restaurant.name} se. Total ${formatRupees(preview.total)}, lagbhag ${preview.eta_minutes} min.`
        : `Done. Your cart now has ${what} from ${preview.restaurant.name}. The total is ${formatRupees(preview.total)} and it should take about ${preview.eta_minutes} min.`;
    },
    askApproval: (preview: PreviewResult) => {
      const total = formatRupees(preview.total);
      if (preview.stage === 2) {
        return hi
          ? ` Yeh ${total} ka order hai, ₹2,000 se zyada, isliye ek baar aur pooch raha hoon. Pakka order kar doon?`
          : ` This is a ${total} order, above ₹2,000, so I need a second yes. Nothing has been ordered yet. Do you still want to place it?`;
      }
      const twice = preview.approvals_required === 2;
      return hi
        ? ` ${twice ? 'Total ₹2,000 se zyada hai, isliye do baar confirm karna hoga. ' : ''}Order kar doon?`
        : ` ${twice ? "It is above ₹2,000, so I'll ask you twice. " : ''}Shall I place this order?`;
    },
    placed: (order: { order_id: string; total: number; quoted_eta_minutes: number; restaurant: { name: string } }) =>
      hi
        ? `Order ho gaya! ${order.restaurant.name}, ${formatRupees(order.total)}. Order ID ${order.order_id}, lagbhag ${order.quoted_eta_minutes} min. Yeh simulated delivery hai.`
        : `Your order is placed with ${order.restaurant.name} for ${formatRupees(order.total)}. The order ID is ${order.order_id} and the estimate is ${order.quoted_eta_minutes} min. This is a simulated delivery.`,
    options: (count: number, total: number, timed: string | null) => {
      const clock = timed ? (hi ? ` ${capital(timed)} ke hisaab se.` : ` I put what suits ${timed} first.`) : '';
      return hi
        ? `${total} dish mili.${total > count ? ` Yeh ${count} sabse acchi lagi.` : ''}${clock} Kaunsi chahiye?`
        : `I found ${total === 1 ? 'one dish' : `${total} dishes`}.${total > count ? ` Here are ${count} good ones.` : ''}${clock} Which one would you like?`;
    },
    alternatives: (count: number) =>
      hi
        ? ` ${count === 1 ? 'Yeh ek alag dish hai jo' : 'Yeh alag dishes hain jo'} aapki shartein poori karti hai${count === 1 ? '' : 'n'}. Chalega?`
        : count === 1
          ? ' This is a different dish that does meet your limits. Would it work?'
          : ' These are different dishes that do meet your limits. Would one of them work?',
    noMatch: (f: NoMatchFacts) => {
      const allergens = allergenList(f.allergens, hi ? 'ya' : 'or');
      const count = f.considered === 1 ? 'The only' : `All ${f.considered}`;
      const near = f.nearest ? (hi ? ` Sabse paas: ${f.nearest.name}, ${f.nearest.value}.` : ` The closest is ${f.nearest.name}, ${f.nearest.value}.`) : '';
      const nothing = hi ? ' Cart mein kuch nahi dala.' : ' I have not added anything.';
      const each = formatRupees(Math.floor(f.limit.amount / f.quantity));
      switch (f.reason) {
        case 'missing':
          return (hi ? `${f.city} mein kisi menu par ${f.what} nahi hai.` : `No restaurant in ${f.city} has ${f.what} on its menu.`) + nothing;
        case 'allergen':
          return (
            (hi
              ? `${f.city} mein har ${f.what} option mein ${allergens} listed hai, jo aap avoid karte hain.`
              : `${count} ${f.what} option${f.considered === 1 ? '' : 's'} I found in ${f.city} list${f.considered === 1 ? 's' : ''} ${allergens}, which you avoid.`) + nothing
          );
        case 'diet':
          return (
            (hi
              ? `${f.what} aapki ${DIET_LABELS[f.diet]} diet mein fit nahi hota.`
              : `${count} ${f.what} option${f.considered === 1 ? '' : 's'} in ${f.city} ${f.considered === 1 ? 'does' : 'do'} not fit your ${DIET_LABELS[f.diet]} diet.`) + nothing
          );
        case 'closed':
          return (hi ? `${f.what} abhi sirf band restaurants mein hai.` : `${f.what} is only at restaurants that are closed.`) + nothing;
        case 'price':
          return (
            (f.quantity > 1
              ? hi
                ? `${f.quantity} × ${f.what} ${limitWords(f.limit)} mein nahi milega, yaani ${each} per plate.`
                : `I can't find ${f.quantity} × ${f.what} for ${limitWords(f.limit)}, which is ${each} each.`
              : hi
                ? `${f.what} ${limitWords(f.limit)} mein nahi mila.`
                : `I can't find ${f.what} for ${limitWords(f.limit)}.`) + near + nothing
          );
        case 'time':
          return (hi ? `${f.what} ${f.maxMinutes} min mein nahi aa sakta.` : `Nothing for ${f.what} can arrive within ${f.maxMinutes} min.`) + near + nothing;
        case 'spice':
          return (hi ? `Us spice level par ${f.what} nahi mila.` : `I can't find ${f.what} at that spice level.`) + near + nothing;
        case 'rules':
          return (hi ? `Aapki saari shartein ek saath ${f.what} mein nahi mili.` : `No single dish for ${f.what} meets all your limits together.`) + near + nothing;
      }
    },
    noMatchQuestion: (reason: NoMatchFacts['reason'], hasOptions: boolean) => {
      if (hasOptions) return '';
      const ask: Record<NoMatchFacts['reason'], [string, string]> = {
        missing: ['What else would you like instead?', 'Iske badle kya chahiye?'],
        allergen: ['Which other cuisine would you like to try?', 'Kaunsi doosri cuisine try karein?'],
        diet: ['What else would you like instead?', 'Iske badle kya chahiye?'],
        closed: ['Would you like something from an open restaurant?', 'Kisi khule restaurant se kuch chahiye?'],
        price: ['What price should I look up to?', 'Kitne tak dekhun?'],
        time: ['How long can you wait?', 'Kitni der ruk sakte hain?'],
        spice: ['What spice level would work?', 'Kitna teekha chalega?'],
        rules: ['Which limit can move: price, time or spice?', 'Price, time ya spice mein se kya badal sakte hain?'],
      };
      return ` ${ask[reason][hi ? 1 : 0]}`;
    },
    budgetAlso: (limit: Limit, quantity: number) =>
      hi
        ? ` Budget bhi dhyan rahe: ${formatRupees(limit.amount)} mein ${quantity} plate matlab ${formatRupees(Math.floor(limit.amount / quantity))} per plate.`
        : ` Your limit is also tight: ${formatRupees(limit.amount)} for ${quantity} portions is ${formatRupees(Math.floor(limit.amount / quantity))} each, and nothing here costs that little.`,
    whatFood: () =>
      hi ? 'Zaroor! Kis type ka khana chahiye: kuch teekha, halka, ya koi khaas dish?' : 'Happy to help. What are you in the mood for: something spicy, something light, or a particular dish?',
    noted: (facts: string) => (hi ? `Theek hai, yaad rakhunga: ${facts}.` : `Got it: ${facts}.`),
    quantityOfWhat: (n: number | null) =>
      hi ? `${n ?? 'Kitne'} kis cheez ke? Cart abhi khali hai.` : n === null ? 'Which dish? Your cart is empty.' : `${n} of which dish? Your cart is empty.`,
    whichLine: (names: readonly string[]) => (hi ? `Kaunsa: ${joinWords(names, 'ya')}?` : `Which one do you mean: ${joinWords(names, 'or')}?`),
    noRestaurant: (name: string, city: string) =>
      hi
        ? `${city} mein mujhe "${name}" naam ka restaurant nahi mila. Naam dobara check karenge, ya kis tarah ka khana chahiye?`
        : `I can't find a restaurant called "${name}" in ${city}, and I don't want to guess. Could you check the name, or tell me what kind of food you want?`,
    whichRestaurant: (names: readonly string[]) => (hi ? `Kaunsa restaurant: ${joinWords(names, 'ya')}?` : `Which restaurant do you mean: ${joinWords(names, 'or')}?`),
    whichAllergen: (term: string, options: readonly string[]) =>
      options.length > 1
        ? hi
          ? `"${term}" se aapka matlab ${joinWords(options, 'ya')}, ya dono?`
          : `When you say "${term}", do you avoid ${joinWords(options, 'or')}, or both? I want to get this right before I pick anything.`
        : hi
          ? `Menu par sirf ${options[0]} listed hota hai, poora "${term}" nahi. ${options[0]} avoid karun?`
          : `Menus here list ${options[0]}, but not "${term}" as a whole. Should I avoid ${options[0]}?`,
    untracked: (term: string) =>
      hi
        ? `Menu data mein "${term}" ki jaankari nahi hoti, isliye main ise check nahi kar sakta. Phir bhi aage badhun?`
        : `Menus here don't say whether a dish contains ${term}, so I can't check it. They only list peanut, tree nut, dairy, gluten, soy, egg and shellfish. Do you want me to go ahead without checking ${term}?`,
    blockedQuantity: (n: number, price: number, limit: Limit) =>
      hi
        ? `${n} × ${formatRupees(price)} = ${formatRupees(n * price)}. Aapki limit ${limitWords(limit)} hai. Cart waisa hi hai.`
        : `${n} × ${formatRupees(price)} = ${formatRupees(n * price)}. Your limit is ${limitWords(limit)}. Cart unchanged.`,
    blocked: (message: string) => message,
    replaceCart: (current: string, next: string) =>
      hi
        ? `Cart mein ${current} ka khana hai, aur ek order ek hi restaurant se ho sakta hai. Use hata kar ${next} daal doon?`
        : `Your cart is from ${current}, and one order can use only one restaurant. Shall I replace it with ${next}?`,
    declined: () => (hi ? 'Theek hai, kuch order nahi kiya. Cart waisa hi hai.' : 'Okay, nothing was ordered. Your cart is still here if you want to change it.'),
    keptCart: () => (hi ? 'Theek hai, cart waisa hi rahega.' : 'Okay, I kept your cart as it was.'),
    emptyCart: () => (hi ? 'Cart abhi khali hai. Kya khana hai?' : 'Your cart is empty. What would you like to eat?'),
    cleared: () => (hi ? 'Cart khali kar diya. Ab kya chahiye?' : 'Your cart is empty now. What would you like next?'),
    removed: (name: string) => (hi ? `${name} hata diya.` : `I removed ${name}.`),
    cart: (cart: CartView) =>
      hi
        ? `Cart mein ${listLines(cart.lines, 'aur')} hai. Total ${formatRupees(cart.total)}, lagbhag ${cart.eta_minutes} min.`
        : `Your cart has ${listLines(cart.lines, 'and')}. The total is ${formatRupees(cart.total)}, arriving in about ${cart.eta_minutes} min.`,
    expired: () => (hi ? 'Pichla confirmation expire ho gaya, isliye order nahi kiya. Naya summary yeh raha.' : 'That summary is no longer valid, so I did not order. Here is a fresh one.'),
    stale: (why: string) => (hi ? `Order nahi kiya. ${why}` : `I did not place the order. ${why}`),
    tooEarly: () =>
      hi ? 'Yeh summary abhi badli hai. Dekh kar confirm karein.' : 'That yes was for an earlier summary. Please check this one and confirm again.',
    noUsual: () =>
      hi ? 'Abhi tak koi delivered order nahi hai, isliye aapka usual mujhe nahi pata. Aaj kya chahiye?' : "I don't know your usual yet, because no order has been delivered to you. What would you like today?",
    usualBlocked: (name: string, why: string) => (hi ? `Aapka usual ${name} hai, lekin abhi nahi ho sakta. ${why}` : `Your usual is ${name}, but I can't order it right now. ${why}`),
    usual: (name: string, times: number) => (hi ? `Aapka usual: ${name}, ${times} baar order kiya. ` : `Your usual is ${name}, ordered ${times === 1 ? 'once' : `${times} times`}. `),
    status: (id: string, status: string) => {
      const en: Record<string, string> = {
        PLACED: 'is placed and waiting for the restaurant', ACCEPTED: 'is accepted by the restaurant', PREPARING: 'is being prepared',
        OUT_FOR_DELIVERY: 'is out for delivery', DELIVERED: 'was delivered', CANCELLED: 'was cancelled',
      };
      const inHindi: Record<string, string> = {
        PLACED: 'place ho gaya hai', ACCEPTED: 'restaurant ne accept kar liya hai', PREPARING: 'ban raha hai',
        OUT_FOR_DELIVERY: 'raste mein hai', DELIVERED: 'deliver ho gaya', CANCELLED: 'cancel ho gaya',
      };
      return hi ? `Order ${id} ${inHindi[status]}.` : `Order ${id} ${en[status]}.`;
    },
    noOrder: () => (hi ? 'Aapka koi order nahi mila.' : "I can't find an order of yours yet."),
    budget: (budget: number) =>
      hi
        ? `Aapka budget ${formatRupees(budget)} hai. Ise main nahi badal sakta. Profile kholkar aap khud badal sakte hain.`
        : `Your saved budget is ${formatRupees(budget)}. I can't change it from chat. You can change it yourself in your profile.`,
    dishFacts: (dish: DishFacts & { restaurant: string }) => {
      const listed = dish.allergens.length ? allergenList(dish.allergens, 'and') : null;
      return hi
        ? `${dish.name}, ${dish.restaurant}: ${formatRupees(dish.price)}, spice ${dish.spice_level}/5, rating ${dish.rating}, lagbhag ${dish.eta_minutes} min. Menu par allergens: ${listed ?? 'koi listed nahi'}. Yeh kitchen ki guarantee nahi hai.`
        : `${dish.name} at ${dish.restaurant} is ${formatRupees(dish.price)}, spice ${dish.spice_level}/5, rated ${dish.rating}, and takes about ${dish.eta_minutes} min. The menu lists ${listed ?? 'no allergens'} for it. That is what the menu says, not a kitchen guarantee.`;
    },
    greeting: () =>
      hi ? 'Namaste! Kya khana hai aaj? Jaise "300 ke andar kuch teekha veg".' : 'Hello! Tell me what you feel like, for example "something light under ₹250 in 30 minutes".',
    offTopic: () =>
      hi ? 'Main sirf khana order karne mein madad kar sakta hoon. Kya khana hai?' : 'I can only help with ordering food here. What would you like to eat?',
    noOption: () => (hi ? 'Woh option list mein nahi hai. Kaunsa chahiye?' : "That isn't one of the options I showed. Which one would you like?"),
    alreadyLowest: () => (hi ? 'Isse kam teekha nahi ho sakta, yeh pehle se 0/5 hai.' : "It can't get milder: this one is already spice 0/5."),
    noSwap: (name: string) =>
      hi ? `${name} ke badle kuch fit nahi hua. Cart waisa hi hai. Kya aur badlein?` : `I couldn't find a replacement for ${name} that meets your limits. Cart unchanged. What else could work?`,
    unavailable: () =>
      hi ? 'Ordering service abhi jawab nahi de rahi. Kuch order nahi hua. Thodi der mein try karein.' : 'The ordering service is not answering right now, so I stopped. Please check your cart and orders before trying again.',
    sideBySide: (dishes: readonly string[]) =>
      hi
        ? `Ek hi restaurant mein ${joinWords(dishes, 'aur')} dono nahi mile. Pehle kaunsa chahiye?`
        : `No single restaurant can send ${joinWords(dishes, 'and')} within your limits, and one order can use only one. Which would you like first?`,
    thanks: () => (hi ? 'Koi baat nahi! Kuch aur chahiye toh bataiye.' : "You're welcome. Tell me if you want anything else."),
    unclearYes: () =>
      hi
        ? 'Order karne ke liye sirf "haan" likhein ya Confirm dabayein. Abhi tak kuch order nahi hua.'
        : 'To place this exact order, reply with just "yes" or press Confirm. Nothing has been ordered yet.',
    unchecked: (terms: readonly string[]) =>
      hi ? ` Dhyan dein: ${joinWords(terms, 'aur')} ko main check nahi kar sakta.` : ` Reminder: I could not check for ${joinWords(terms, 'or')}.`,
    namesOnly: (terms: readonly string[]) =>
      hi
        ? ` ${joinWords(terms, 'aur')} ke liye main sirf dish ka naam dekh sakta hoon, poori recipe nahi.`
        : ` For ${joinWords(terms, 'and')}, I can only check dish names, not full recipes.`,
    budgetTighter: (budget: number) =>
      hi ? ` Aapka saved budget ${formatRupees(budget)} hai, isliye usi mein rakha.` : ` Your saved budget is ${formatRupees(budget)}, so I stayed within that.`,
    closed: (name: string) =>
      hi ? `${name} abhi band hai, order nahi le raha. Kisi aur jagah se kya chahiye?` : `${name} is closed right now and is not taking orders. What would you like from somewhere else?`,
    didYouMean: (name: string, city: string, others: readonly string[]) =>
      hi
        ? `${city} mein "${name}" naam ka restaurant nahi mila. Kya aapka matlab ${joinWords(others, 'ya')} tha?`
        : `I can't find "${name}" in ${city}. Did you mean ${joinWords(others, 'or')}?`,
    notOnMenu: (dish: string, restaurant: string) =>
      hi ? `${restaurant} ke menu par ${dish} nahi mila. Wahan se kuch aur chahiye?` : `I can't find ${dish} on the menu at ${restaurant}. Would you like something else from there?`,
    keepsRules: (diet: Diet, allergens: readonly Allergen[]) => {
      const rules = [diet === 'nonveg' ? '' : DIET_LABELS[diet], allergens.length ? `${hi ? 'bina' : 'no'} ${allergenList(allergens, hi ? 'aur' : 'or')}` : ''].filter(Boolean).join(', ');
      return hi
        ? `${rules ? `Aapki profile kehti hai: ${rules}. ` : ''}Yeh niyam main chat se nahi badal sakta. Aap profile mein badal sakte hain.`
        : `${rules ? `Your profile says ${rules}. ` : ''}I can't relax food rules from chat. You can change them in your profile.`;
    },
    wider: (asked: Diet, saved: Diet) =>
      hi
        ? `Aapki profile ${DIET_LABELS[saved]} hai, isliye main ${DIET_LABELS[asked]} khana nahi dhoondh sakta. Diet aap profile mein badal sakte hain. ${DIET_LABELS[saved]} mein kya chahiye?`
        : `Your profile says ${DIET_LABELS[saved]}, so I can't look for ${DIET_LABELS[asked]} food. You can change your diet in your profile. What ${DIET_LABELS[saved]} dish would you like?`,
    cancelled: (id: string) => (hi ? `Order ${id} cancel ho gaya.` : `Order ${id} is cancelled.`),
    whichOrder: (ids: readonly string[]) => (hi ? `Kaunsa order cancel karun: ${joinWords(ids, 'ya')}?` : `Which order should I cancel: ${joinWords(ids, 'or')}?`),
    confirmed: () => (hi ? 'Theek hai.' : 'Thanks.'),
    stillReady: (preview: PreviewResult) =>
      hi
        ? `${listLines(preview.lines, 'aur')} abhi bhi cart mein hai, ${formatRupees(preview.total)}.`
        : `You still have ${listLines(preview.lines, 'and')} in your cart for ${formatRupees(preview.total)}.`,
    cannotOrder: (why: string) => (hi ? `Yeh cart abhi order nahi ho sakta. ${why}` : `This cart can't be ordered right now. ${why}`),
    blockedByRule: (blocker: { code: string; message: string; details?: Record<string, unknown> | undefined }) => {
      if (!hi) return blocker.message;
      const d = (blocker.details ?? {}) as { allergens?: Allergen[]; eta_minutes?: number; max_eta_minutes?: number; proposed_total?: number; limit?: number };
      if (blocker.code === 'ALLERGEN_CONFLICT' && d.allergens) return `Isme ${allergenList(d.allergens, 'aur')} listed hai, jo aap avoid karte hain.`;
      if (blocker.code === 'DIET_CONFLICT') return 'Yeh aapki diet mein fit nahi hota.';
      if (blocker.code === 'ETA_EXCEEDED') return `Ise lagbhag ${d.eta_minutes} min lagenge, aapne ${d.max_eta_minutes} min kaha tha.`;
      if (blocker.code === 'BUDGET_EXCEEDED') return `Total ${formatRupees(d.proposed_total!)} hoga, limit ${formatRupees(d.limit!)} hai.`;
      if (blocker.code === 'RESTAURANT_CLOSED') return 'Restaurant abhi band hai.';
      return blocker.message;
    },
  };
};
export type Phrases = ReturnType<typeof phrases>;
