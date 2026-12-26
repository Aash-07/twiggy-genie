import { lexiconFrom } from '@twiggy/agent';
import { readDataset } from '@twiggy/commerce';
import { dataDirectory } from '../../scripts/env.ts';

const data = await readDataset(dataDirectory);
/** The same words the server builds from its catalogue at start-up. */
export const lexicon = lexiconFrom({
  dishes: data.dishes.map((dish) => dish.name),
  restaurants: data.restaurants.map((restaurant) => restaurant.name),
});
