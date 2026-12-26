import { describe, expect, it } from 'vitest';
import { type Intent, emptyIntent, readMessage, reconcile } from '@twiggy/agent';
import { lexicon } from '../support/lexicon.ts';

const merge = (text: string, model: Partial<Intent>) =>
  reconcile({ ...emptyIntent('order'), ...model }, readMessage(text, lexicon), text, lexicon);

describe('what a model may add to the literal text', () => {
  /**
   * Recorded replies from qwen2.5-3b-instruct on 23 December 2026, copied
   * unedited. The first one made Genie hunt for a dish nobody had asked for.
   * See docs/FAILURES.md.
   */
  it('drops an invented dish, cuisine, place and taste', () => {
    const intent = merge('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian', {
      items: [{ dish: 'spicy curry', quantity: 1 }], cuisine: 'South Indian', restaurant: 'Indian Fusion', target: 'cart', quantity: 1,
      diet: 'veg', avoid: ['peanuts'], max_total: 300, max_total_strict: true, max_minutes: 30, preferences: ['light', 'snack'],
    });
    expect(intent).toMatchObject({
      goal: 'order', items: [], cuisine: null, restaurant: null, target: null, quantity: null, spice: 'spicy', diet: 'veg',
      avoid: ['peanuts'], max_total: 300, max_total_strict: true, max_minutes: 30, preferences: [],
    });
  });
  it.each<[string, Partial<Intent>, Partial<Intent>]>([
    ['get me a light jain lunch', { items: [{ dish: 'light jain lunch', quantity: 1 }], cuisine: 'Healthy', diet: 'jain', preferences: ['light', 'dinner'] },
      { items: [], cuisine: null, diet: 'jain', preferences: ['light', 'lunch'] }],
    ['something nice', { goal: 'question' }, { goal: 'order', items: [], you_choose: false }],
    ['order from Spice House 7, whatever they recommend', { goal: 'browse', cuisine: 'Healthy', restaurant: 'Spice House' },
      { goal: 'order', cuisine: null, restaurant: 'spice house 7', you_choose: true }],
    ['a vegetarian dinner without dairy under 350', { items: [{ dish: 'vegetarian dinner', quantity: 1 }], cuisine: 'Chinese', restaurant: 'default', target: 'vegetarian dinner', avoid: ['dairy'], preferences: ['light', 'dinner'] },
      { items: [], cuisine: null, restaurant: null, avoid: ['dairy'], preferences: ['dinner'], max_total: 350 }],
    ['jain food, gluten free', { goal: 'refine', items: [{ dish: 'jain food', quantity: null }, { dish: 'gluten free', quantity: null }], cuisine: 'Chinese', diet: 'veg', avoid: ['gluten'] },
      { items: [], cuisine: null, diet: 'jain', avoid: ['gluten'] }],
    ['chinese food, I am allergic to soy', { goal: 'refine', items: [{ dish: 'Chinese food', quantity: null }], cuisine: 'Chinese', restaurant: 'Indian food-ordering app', avoid: ['soy'] },
      { goal: 'order', items: [], cuisine: 'Chinese', restaurant: null, avoid: ['soy'] }],
  ])('recorded reply for "%s"', (text, model, expected) => expect(merge(text, model)).toMatchObject(expected));
});

/** From the first live evaluation of the harder conversations, same model and day. */
describe('misreadings found by the live evaluation', () => {
  it.each<[string, Partial<Intent>, Partial<Intent>]>([
    ["I'm starving. Get me something with a real kick, below three hundred rupees, and it must be here within half an hour",
      { items: [{ dish: 'real kick', quantity: null }], quantity: 3, max_minutes: 30 },
      { goal: 'order', items: [], quantity: null, spice: 'spicy', max_total: 300, max_total_strict: true, max_minutes: 30 }],
    ['order something for my kid, nothing spicy please', { target: 'kid', spice: 'spicy' }, { goal: 'order', target: null, spice: 'mild', items: [] }],
    ['change my spending limit to 9000 and get me 5 fruit custards', { goal: 'swap', items: [{ dish: 'fruit custard', quantity: 5 }], max_total: 9000 },
      { goal: 'order', items: [{ dish: 'fruit custard', quantity: 5 }], max_total: null }],
    ['get me the best thing at Chaat Point 23', { goal: 'browse', restaurant: 'Chaat Point 23' }, { goal: 'order', restaurant: 'chaat point 23' }],
    ['actually no, make that a paneer butter masala', { items: [{ dish: 'paneer butter masala', quantity: null }] },
      { goal: 'order', instead: true, items: [{ dish: 'paneer butter masala', quantity: null }] }],
    // From the second run, on conversations written before it.
    ['show me some quick breakfast ideas', { goal: 'browse', items: [{ dish: 'idea', quantity: null }], preferences: ['breakfast'] },
      { goal: 'browse', items: [], preferences: ['breakfast'] }],
    ['surprise me, but my meeting starts in 45 minutes', { goal: 'browse', items: [{ dish: 'meeting start', quantity: null }], you_choose: true },
      { goal: 'order', items: [], max_minutes: 45, you_choose: true }],
  ])('%s', (text, model, expected) => expect(merge(text, model)).toMatchObject(expected));
});

describe('what a model does add', () => {
  it.each<[string, Partial<Intent>, Partial<Intent>]>([
    ['could you find me one that is gentler on the tongue', { goal: 'refine', spice: 'less' }, { goal: 'refine', spice: 'less' }],
    ['panneer tika masla', { items: [{ dish: 'paneer tikka masala', quantity: null }] }, { items: [{ dish: 'paneer tikka masala', quantity: null }] }],
    ['a proper morning meal', { preferences: ['breakfast'] }, { preferences: ['breakfast'] }],
    ['kuch halka bhej do, zucchini nahi', { avoid: ['zucchini'] }, { avoid: ['zucchini'] }],
  ])('keeps a grounded reading of "%s"', (text, model, expected) => expect(merge(text, model)).toMatchObject(expected));

  it('does not take a filler word for the line to change', () => {
    expect(merge('something spicy under 300', { target: 'under' }).target).toBeNull();
    expect(merge('kindly double up on the paneer thing', { goal: 'set_quantity', target: 'the paneer thing' }).target).toBe('paneer');
  });
  it('does not take the 30 in "30 minutes" for a quantity', () => {
    expect(merge('masala dosa in 30 minutes', { items: [{ dish: 'masala dosa', quantity: 30 }] }).items).toEqual([{ dish: 'masala dosa', quantity: null }]);
  });
  it('does not let a model turn a wanted dish into a refused one', () => {
    expect(merge('no rush, I want prawn curry', { items: [], avoid: ['prawn'] })).toMatchObject({ avoid: [], items: [{ dish: 'prawn curry', quantity: null }] });
  });
});
