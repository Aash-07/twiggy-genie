import { connect, readDataset, seedCatalogue } from '@twiggy/commerce';
import { databaseUrl, dataDirectory } from './env.ts';

const { db, close } = connect(databaseUrl());
try {
  const data = await readDataset(dataDirectory);
  await seedCatalogue(db, data);
  console.log(`Seeded ${data.restaurants.length} restaurants and ${data.dishes.length} dishes.`);
} finally {
  await close();
}
