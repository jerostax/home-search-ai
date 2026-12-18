// Runs a hybrid search from the terminal, to try queries before the LLM fills them in (step 3).
//   npx tsx scripts/search-listings.ts '{"query":"lumineux et calme","city":"Lyon","maxPrice":400000}'
//   npx tsx scripts/search-listings.ts '{...}' --explain   # prints Postgres' plan instead of results
// Each run with a "query" makes one Voyage call (free tier: 3 requests per minute).
import "./load-env";
import { prisma } from "../src/db/client";
import { createVoyageEmbedder } from "../src/core/embeddings";
import { AMENITIES, SearchParamsSchema, buildSearchQuery, searchListings } from "../src/core/search";

async function main() {
  const params = JSON.parse(process.argv[2] ?? "{}");
  const apiKey = process.env.VOYAGE_API_KEY;
  if (!apiKey) throw new Error("VOYAGE_API_KEY is not set");
  const embed = createVoyageEmbedder({ apiKey });

  if (process.argv.includes("--explain")) {
    const p = SearchParamsSchema.parse(params);
    const vector = p.query ? (await embed([p.query], "query")).embeddings[0] : null;
    const query = buildSearchQuery(p, vector);
    const plan = await prisma.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN ANALYZE ${query.text}`,
      ...query.values,
    );
    // Shorten the 1,024-number vector literal so the plan stays readable.
    console.log(plan.map((line) => line["QUERY PLAN"].replace(/'\[[^\]]+\]'/g, "'[…]'")).join("\n"));
    return;
  }

  const results = await searchListings({ embed, queryRaw: (sql) => prisma.$queryRaw(sql) }, params);
  for (const r of results) {
    const price = r.transactionType === "SALE" ? `${r.price} €` : `${r.price} €/mois`;
    const score = r.similarity === null ? "" : ` · similarité ${r.similarity.toFixed(3)}`;
    const amenities = AMENITIES.filter((a) => r[a]).map((a) => a.slice(3).toLowerCase());
    console.log(`#${r.id} ${r.title} (${r.city}, ${r.rooms} p., ${r.squareMeters} m², ${price})${score} [${amenities.join(", ")}]`);
  }
  if (results.length === 0) console.log("No listing matches.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
