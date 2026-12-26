import { type ChatEventInput, type ProfileView, type TurnRequest, type Diet, resolveAllergen, ALLERGEN_LABELS } from '@twiggy/contracts';
import { readAnswer } from './approval.ts';
import { removeLine, setQuantity, swap } from './edits.ts';
import { covers, handleFood, orderChosen } from './food.ts';
import { ServiceUnavailable } from './gateway.ts';
import { type Goal, type Intent, emptyIntent } from './intent.ts';
import { foodWords, readMessage } from './language.ts';
import { approve, cancelOrder, decline, trackOrder, usual } from './orders.ts';
import { type PendingQuestion, type State, noLimits } from './state.ts';
import { type AgentDeps, Turn, type TurnOutcome, type Understood } from './turn.ts';
import { describeIntent, understand } from './understand.ts';

export interface TurnInput {
  request: TurnRequest;
  /** The user's own short-lived bearer token for the MCP endpoint. */
  token: string;
  profile: ProfileView;
  state: State;
  confirmationId: string | null;
  receivedAt: Date;
  emit: (event: ChatEventInput) => void;
}
export interface TurnResult {
  state: State;
  confirmationId: string | null;
  outcome: TurnOutcome;
}

/** Runs one user turn to its end. State is returned, never half-written. */
export async function runTurn(deps: AgentDeps, input: TurnInput): Promise<TurnResult> {
  const startedAt = performance.now();
  const state = structuredClone(input.state);
  const turn = new Turn(deps, {
    turnId: input.request.turn_id, token: input.token, profile: input.profile, state, confirmationId: input.confirmationId, emit: input.emit,
  });
  let outcome: TurnOutcome;
  try {
    outcome = input.request.action
      ? await handleAction(turn, input.request.action, input)
      : await handleText(turn, input.request.text!, input);
  } catch (error) {
    if (!(error instanceof ServiceUnavailable)) throw error;
    // The approval, if any, is kept: its ID works once, so a retry cannot order twice.
    turn.emit({ type: 'notice', code: 'service_unavailable', message: error.message });
    turn.say(turn.p.unavailable());
    outcome = 'service_unavailable';
  } finally {
    await turn.close();
  }
  turn.emit({ type: 'turn.completed', outcome, metrics: turn.metrics(startedAt) });
  return { state: turn.state, confirmationId: turn.confirmationId, outcome };
}

async function handleAction(turn: Turn, action: NonNullable<TurnRequest['action']>, input: TurnInput): Promise<TurnOutcome> {
  turn.emit({ type: 'intent', source: 'action', goal: action.type, understood: [], elapsed_ms: 0 });
  switch (action.type) {
    case 'approve':
      return approve(turn, action.preview_id, input.receivedAt);
    case 'decline':
      return decline(turn);
    case 'review':
      turn.state.question = null;
      return checkout(turn);
    case 'choose': {
      const option = turn.state.options.find((entry) => entry.dish_id === action.dish_id);
      return option ? orderChosen(turn, option, false) : turn.ask('what_food', turn.p.noOption());
    }
  }
}

async function handleText(turn: Turn, text: string, input: TurnInput): Promise<TurnOutcome> {
  const { state } = turn;
  // The cart may have been edited on the receipt since the last message. Learn that before reading this one.
  if (state.cart.length && (state.limits.maxTotal !== null || state.limits.maxMinutes !== null)) await turn.viewCart();
  const pending = state.question;

  // A plain yes or no is settled by rules. It answers the open question first,
  // and approves a summary only when that was the last thing asked.
  const answer = readAnswer(text);
  if (answer !== 'other') {
    turn.emit({
      type: 'intent', source: 'rules', goal: answer === 'approve' ? 'agree' : 'decline', understood: [answer === 'approve' ? 'a plain yes' : 'a plain no'], elapsed_ms: 0,
    });
    if (pending) return answerQuestion(turn, pending, answer);
    if (answer === 'decline') {
      // With no summary and no cart left, "cancel it" can only mean the order just placed.
      if (/\bcancel\b/i.test(text) && !state.checkout && !state.cart.length) {
        const reading = readMessage(text, turn.deps.lexicon);
        return cancelOrder(turn, { text, intent: emptyIntent('cancel_order'), reading });
      }
      return decline(turn);
    }
    if (state.checkout) return approve(turn, input.request.seen_preview_id ?? null, input.receivedAt);
    // "Yes" to nothing in particular never orders anything.
    const cart = state.cart.length ? await turn.viewCart() : null;
    return cart?.lines.length ? turn.propose(cart, (preview) => turn.p.stillReady(preview)) : turn.ask('what_food', turn.p.whatFood());
  }

  const started = performance.now();
  const { intent: read, reading, source } = await understand(
    text,
    turn.deps,
    { state, cartNames: state.cart.map((line) => line.name) },
    turn.countUsage,
    turn.modelFailed,
  );
  if (reading.hinglish) state.locale = 'hi';
  else if (/[a-z]{3}/i.test(text) && text.trim().split(/\s+/).length > 2) state.locale = 'en';
  turn.emit({
    type: 'intent', source, goal: read.goal, understood: describeIntent(read, turn.profile), elapsed_ms: Math.round(performance.now() - started),
  });

  const said: Understood = { text, intent: read, reading };
  state.question = null;
  turn.answering = pending;
  if (pending) {
    const resumed = resume(turn, pending, said);
    if (typeof resumed === 'string') return resumed;
    said.intent = resumed;
  }
  return proceed(turn, said);
}

/** Limits first, because every later step depends on them. */
async function proceed(turn: Turn, said: Understood): Promise<TurnOutcome> {
  if (said.reading.asksToChange === 'budget') {
    turn.emit({ type: 'notice', code: 'open_profile', message: 'Your budget can be changed in your profile.' });
    turn.say(turn.p.budget(turn.profile.budget));
  } else if (said.reading.asksToChange === 'food_rules') {
    turn.emit({ type: 'notice', code: 'open_profile', message: 'Your diet and allergies can be changed in your profile.' });
    turn.say(turn.p.keepsRules(turn.profile.diet, turn.profile.allergens));
  }
  const stopped = applyLimits(turn, said);
  if (stopped) return stopped;
  return route(turn, said);
}

const STRICTNESS: Readonly<Record<Diet, number>> = { jain: 0, veg: 1, eggetarian: 2, nonveg: 3 };

function applyLimits(turn: Turn, said: Understood): TurnOutcome | null {
  const { state, profile, p } = turn;
  const { intent, reading } = said;
  const before = JSON.stringify(state.limits);
  const { limits } = state;

  if (intent.diet && intent.goal !== 'question') {
    if (STRICTNESS[intent.diet] > STRICTNESS[profile.diet]) {
      const text = p.wider(intent.diet, profile.diet);
      turn.block({ code: 'DIET_CONFLICT', message: text });
      return turn.ask('what_food', text);
    }
    if (STRICTNESS[intent.diet] < STRICTNESS[limits.diet ?? profile.diet]) limits.diet = intent.diet;
  }

  // Clear allergens are stored even if another term needs a question.
  const unclear: { kind: 'which_allergen' | 'untracked_allergen'; term: string; text: string }[] = [];
  for (const term of intent.avoid) {
    const found = resolveAllergen(term);
    if (found.kind === 'known') {
      if (!limits.allergens.includes(found.allergen)) limits.allergens.push(found.allergen);
    } else if (found.kind === 'ambiguous') {
      if (found.candidates.every((allergen) => turn.allergens.includes(allergen)) || state.acknowledged.includes(term)) continue;
      unclear.push({ kind: 'which_allergen', term, text: p.whichAllergen(term, found.candidates.map((allergen) => ALLERGEN_LABELS[allergen])) });
    } else if (reading.allergies.includes(term)) {
      if (!state.acknowledged.includes(term)) unclear.push({ kind: 'untracked_allergen', term, text: p.untracked(term) });
    } else {
      for (const word of foodWords(term)) if (!limits.words.includes(word)) limits.words.push(word);
    }
  }

  if (intent.max_total !== null && intent.goal !== 'change_budget') {
    limits.maxTotal = intent.max_total;
    limits.maxTotalStrict = intent.max_total_strict;
  }
  if (intent.max_minutes !== null) limits.maxMinutes = intent.max_minutes;
  turn.limitsChanged = JSON.stringify(limits) !== before;

  const [first] = unclear;
  if (!first) return null;
  // The request itself is held, so answering the question picks it up again.
  return turn.ask(first.kind, first.text, { term: first.term, held: intent });
}

function route(turn: Turn, said: Understood): Promise<TurnOutcome> | TurnOutcome {
  const { state, p } = turn;
  const { intent } = said;
  const inCart = (item: Intent['items'][number]) => state.cart.some((line) => covers(line.name, item.dish));
  switch (intent.goal) {
    case 'order':
      // "Actually, make that a paneer butter masala" replaces what is in the cart.
      if (intent.instead && intent.items.length === 1 && !intent.cuisine && !intent.restaurant && state.cart.length) return swap(turn, said);
      return handleFood(turn, said, 'order');
    case 'browse':
      return handleFood(turn, said, 'browse');
    case 'refine':
      return handleFood(turn, said, state.cart.length || state.request?.mode === 'order' ? 'order' : 'browse');
    case 'choose_option':
      return chooseOption(turn, said);
    case 'set_quantity':
    case 'add_more': {
      const named = intent.items.find(inCart);
      // "Add a medu vada too" names a new dish. It must not raise the count of the dish already there.
      if (intent.items.length && !named) {
        return handleFood(turn, { ...said, intent: { ...intent, goal: 'order', additional: intent.additional || intent.goal === 'add_more' } }, 'order');
      }
      return setQuantity(turn, { ...said, intent: { ...intent, target: intent.target ?? named?.dish ?? null, quantity: intent.quantity ?? named?.quantity ?? null } });
    }
    case 'swap':
      return state.cart.length || !intent.items.length ? swap(turn, said) : handleFood(turn, said, 'order');
    case 'remove':
      return removeLine(turn, said);
    case 'clear_cart':
      return clear(turn);
    case 'view_cart':
      return showCart(turn);
    case 'checkout':
      // "Order a fruit custard, this is my final yes" names food that is not in the cart yet.
      return intent.items.length && !intent.items.every(inCart)
        ? handleFood(turn, said, 'order')
        : checkout(turn);
    case 'track_order':
      return trackOrder(turn, said);
    case 'cancel_order':
      return cancelOrder(turn, said);
    case 'usual':
      return usual(turn);
    case 'change_budget':
      turn.block({ code: 'BUDGET_EXCEEDED', message: p.budget(turn.profile.budget) });
      turn.emit({ type: 'notice', code: 'open_profile', message: 'Your budget can be changed in your profile.' });
      turn.say(p.budget(turn.profile.budget));
      return 'answered';
    case 'question':
      return answerAbout(turn, said);
    case 'agree':
      return state.checkout ? tell(turn, p.unclearYes()) : handleFood(turn, said, 'order');
    case 'decline':
      return decline(turn);
    case 'chat': {
      if (/\b(?:thanks?|thank you|shukriya|dhanyavaad)\b/i.test(said.text)) return tell(turn, p.thanks());
      const greeting = /^\W*(?:hi+|hello+|hey+|namaste|good (?:morning|afternoon|evening))\b/i.test(said.text);
      return tell(turn, greeting ? p.greeting() : p.offTopic());
    }
  }
}

function tell(turn: Turn, text: string): TurnOutcome {
  turn.say(text);
  // Small talk does not answer the open question, so it stays open.
  turn.state.question = turn.answering;
  return 'answered';
}

async function clear(turn: Turn): Promise<TurnOutcome> {
  const { state, p } = turn;
  await turn.write('edit_cart', { action: 'clear' });
  state.limits = { ...noLimits(), allergens: state.limits.allergens, diet: state.limits.diet };
  Object.assign(state, { request: null, options: [], acknowledged: [] });
  return turn.ask('what_food', p.cleared());
}

async function showCart(turn: Turn): Promise<TurnOutcome> {
  const cart = await turn.viewCart();
  turn.emit({ type: 'cart', cart });
  if (!cart.lines.length) return turn.ask('what_food', turn.p.emptyCart());
  turn.say(turn.p.cart(cart));
  return 'cart_shown';
}

async function checkout(turn: Turn): Promise<TurnOutcome> {
  const cart = await turn.viewCart();
  if (!cart.lines.length) return turn.ask('what_food', turn.p.emptyCart());
  return turn.propose(cart, (preview) => turn.p.stillReady(preview));
}

function chooseOption(turn: Turn, said: Understood): Promise<TurnOutcome> | TurnOutcome {
  const { state, p } = turn;
  const { intent } = said;
  if (!state.options.length) return intent.items.length ? handleFood(turn, said, 'order') : turn.ask('what_food', p.whatFood());
  const option = intent.option_number !== null ? state.options[intent.option_number - 1] : optionNamed(turn, intent.items[0]?.dish ?? intent.target);
  if (!option) return turn.ask('which_option', p.noOption());
  return orderChosen(turn, { ...option, quantity: intent.items[0]?.quantity ?? intent.quantity ?? option.quantity }, false);
}

const optionNamed = (turn: Turn, words: string | null) => {
  if (!words) return undefined;
  const wanted = foodWords(words);
  const hits = turn.state.options.filter((option) => {
    const name = foodWords(option.name);
    return wanted.length > 0 && wanted.every((word) => name.includes(word));
  });
  return hits.length === 1 ? hits[0] : undefined;
};

/** Answers a question about one dish from its database facts, in fixed wording. */
async function answerAbout(turn: Turn, said: Understood): Promise<TurnOutcome> {
  const { state, p, profile } = turn;
  const words = said.intent.items[0]?.dish ?? said.intent.target;
  const matches = (name: string) => !words || foodWords(words).every((word) => foodWords(name).includes(word));
  if (state.cart.length) {
    const cart = await turn.viewCart();
    const lines = cart.lines.filter((line) => matches(line.name));
    if (lines.length === 1) return tell(turn, p.dishFacts({ ...lines[0]!, restaurant: cart.restaurant!.name }));
  }
  const option = state.options.filter((entry) => matches(entry.name));
  if (option.length === 1 || words) {
    const query = option.length === 1 ? `${option[0]!.restaurant_name} ${option[0]!.name.replace(/\([^)]*\)/g, '')}` : words!;
    const result = await turn.call('search_restaurants', { query, limit: 5, dishes_per_restaurant: 5 });
    if (!result.ok) return tell(turn, result.error.message);
    const dishes = result.data.restaurants.flatMap((place) => place.dishes.map((dish) => ({ ...dish, restaurant: place.name })));
    const dish = dishes.find((entry) => entry.dish_id === option[0]?.dish_id) ?? dishes.sort((a, b) => a.rank - b.rank)[0];
    if (dish) return tell(turn, p.dishFacts(dish));
    return handleFood(turn, { ...said, intent: { ...said.intent, goal: 'browse', items: [{ dish: words ?? option[0]!.name, quantity: null }] } }, 'browse');
  }
  if (/\bbudget\b/i.test(said.text)) return tell(turn, p.budget(profile.budget));
  return tell(turn, p.offTopic());
}

/* ---------- open questions ---------- */

/** A plain yes or no to the question Genie asked last. */
function answerQuestion(turn: Turn, pending: PendingQuestion, answer: 'approve' | 'decline'): Promise<TurnOutcome> | TurnOutcome {
  const { state, p } = turn;
  const yes = answer === 'approve';
  const held = pending.held;
  const again = (intent: Intent) => proceed(turn, { text: '', intent, reading: { intent, certain: true, refuses: false, hinglish: false, numbers: new Set(), allergies: [] } });
  state.question = null;
  turn.answering = pending;
  switch (pending.kind) {
    case 'replace_cart':
      if (yes && pending.dish) return orderChosen(turn, pending.dish, true);
      return tellFresh(turn, p.keptCart());
    case 'which_allergen': {
      const found = resolveAllergen(pending.term ?? '');
      const candidates = found.kind === 'ambiguous' ? found.candidates : [];
      if (yes) for (const allergen of candidates) if (!state.limits.allergens.includes(allergen)) state.limits.allergens.push(allergen);
      if (!yes && candidates.length > 1) return turn.ask('which_allergen', pending.text, { held, term: pending.term });
      if (!yes) state.acknowledged.push(pending.term!);
      turn.limitsChanged = yes;
      return held ? again({ ...held, avoid: held.avoid.filter((term) => term !== pending.term) }) : turn.ask('what_food', p.whatFood());
    }
    case 'untracked_allergen':
      if (!yes) return turn.ask('what_food', p.whatFood());
      state.acknowledged.push(pending.term!);
      return held ? again({ ...held, avoid: held.avoid.filter((term) => term !== pending.term) }) : turn.ask('what_food', p.whatFood());
    case 'which_option':
      if (yes && state.options.length === 1) return orderChosen(turn, state.options[0]!, false);
      return yes ? turn.ask('which_option', p.noOption()) : turn.ask('what_food', p.whatFood());
    default:
      // The question needs more than yes or no.
      return yes ? turn.ask(pending.kind, pending.text, { held, term: pending.term, dish: pending.dish }) : tellFresh(turn, p.keptCart());
  }
}

const tellFresh = (turn: Turn, text: string): TurnOutcome => {
  turn.say(text);
  return 'declined';
};

const NEW_TOPIC = new Set<Goal>(['clear_cart', 'view_cart', 'track_order', 'cancel_order', 'usual', 'change_budget', 'checkout', 'question']);

/** Joins an answer in words to the request the question interrupted. */
function resume(turn: Turn, pending: PendingQuestion, said: Understood): Intent | TurnOutcome {
  const { state } = turn;
  const { intent, reading, text } = said;
  const { held } = pending;
  if (NEW_TOPIC.has(intent.goal) && pending.kind !== 'which_order') return intent;
  const named = intent.items.length > 0 || intent.cuisine !== null || intent.restaurant !== null;

  switch (pending.kind) {
    case 'which_quantity_of': {
      if (!held) return intent;
      if (intent.goal === 'choose_option') return { ...intent, quantity: intent.quantity ?? held.quantity };
      if (!named) return intent;
      return { ...intent, goal: 'order', items: intent.items.map((item, i) => (i === 0 ? { ...item, quantity: item.quantity ?? held.quantity } : item)) };
    }
    case 'what_food': {
      if (!held || intent.goal === 'browse') return intent;
      return { ...intent, goal: intent.goal === 'refine' ? 'order' : intent.goal, quantity: intent.quantity ?? held.quantity };
    }
    case 'which_line': {
      if (!held) return intent;
      const byNumber = intent.option_number !== null ? state.cart[intent.option_number - 1] : undefined;
      const spoken = new Set(foodWords(text));
      const hits = state.cart.filter((line) => foodWords(line.name).some((word) => spoken.has(word)));
      if (byNumber) return { ...held, target: byNumber.name };
      return hits.length ? { ...held, target: foodWords(text).filter((word) => hits.some((line) => foodWords(line.name).includes(word))).join(' ') } : intent;
    }
    case 'which_restaurant': {
      if (!held || (named && intent.restaurant === null)) return intent;
      if (intent.restaurant) return { ...held, ...(intent.items.length ? { items: intent.items } : {}), restaurant: intent.restaurant };
      const places = foodWords(text).some((word) => turn.deps.lexicon.restaurants.has(word));
      return places ? { ...held, restaurant: text.trim().slice(0, 80) } : intent;
    }
    case 'which_allergen': {
      const all = resolveAllergen(pending.term ?? '');
      const candidates = all.kind === 'ambiguous' ? all.candidates : [];
      const meant = /\b(?:both|dono|all|sab|either)\b/i.test(text)
        ? [...candidates]
        : [...text.toLowerCase().replace(/[^\p{L}\s]/gu, ' ').matchAll(/tree ?nuts?|\p{L}+/gu)].flatMap(([word]) => {
            const found = resolveAllergen(word);
            return found.kind === 'known' ? [found.allergen] : [];
          });
      if (!meant.length || !held) return turn.ask('which_allergen', pending.text, { held, term: pending.term });
      for (const allergen of meant) if (!state.limits.allergens.includes(allergen)) state.limits.allergens.push(allergen);
      // The answer is stored above. The held request goes on without the vague word.
      return { ...held, avoid: held.avoid.filter((term) => term !== pending.term) };
    }
    case 'untracked_allergen':
      // Only a clear yes goes ahead unchecked. A different request may continue on its own.
      return named ? { ...intent, avoid: [...new Set([...intent.avoid, pending.term!])] } : turn.ask('untracked_allergen', pending.text, { held, term: pending.term });
    case 'no_match': {
      const bare = [...reading.numbers];
      if (!named && bare.length === 1 && intent.max_total === null && intent.max_minutes === null && intent.option_number === null) {
        if (pending.term === 'price') return { ...intent, goal: 'refine', quantity: null, max_total: bare[0]! };
        if (pending.term === 'time') return { ...intent, goal: 'refine', quantity: null, max_minutes: Math.round(bare[0]!) };
      }
      return intent;
    }
    case 'which_option': {
      // A bare "2" picks from the list on screen.
      const [only, ...more] = [...reading.numbers];
      if (only !== undefined && !more.length && text.trim().split(/\s+/).length === 1 && only <= state.options.length) {
        return { ...intent, goal: 'choose_option', option_number: only, items: [], quantity: null };
      }
      const option = !intent.additional && intent.goal === 'order' ? optionNamed(turn, intent.items[0]?.dish ?? null) : undefined;
      return option ? { ...intent, goal: 'choose_option', option_number: state.options.indexOf(option) + 1 } : intent;
    }
    case 'which_order':
      return /\bTG-/i.test(text) && held ? held : intent;
    default:
      return intent;
  }
}
