import { getDb, q } from "../src/lib/db";

// getDb() seeds from data/*.json when the tables are empty, then this reports what is there.
async function main() {
  await getDb();
  const [restaurants] = await q("SELECT count(*)::int AS n FROM restaurants");
  const [dishes] = await q("SELECT count(*)::int AS n FROM dishes");
  console.log(`Seeded ${restaurants.n} restaurants and ${dishes.n} dishes.`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
