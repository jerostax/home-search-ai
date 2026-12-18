// Computes the embedding of each listing with Voyage and stores it in listings.embedding.
//   npx tsx scripts/embed-listings.ts --dry-run   # database host, listings and estimated tokens; no API call
//   npx tsx scripts/embed-listings.ts             # embeds listings that have no embedding yet
//   npx tsx scripts/embed-listings.ts --all       # re-embeds every listing (after a model change)
import "./load-env";
import { setTimeout as sleep } from "node:timers/promises";
import { prisma } from "../src/db/client";
import {
  EMBEDDING_MODEL,
  MAX_TEXTS_PER_REQUEST,
  createVoyageEmbedder,
  estimateTokens,
  toBatches,
  toEmbeddingText,
  toVectorLiteral,
} from "../src/core/embeddings";

// Without a payment method, Voyage allows only 3 requests and 10K tokens per minute (free tokens
// apply either way). Small batches, one per minute, stay under both limits.
const FREE_TIER_TOKENS_PER_REQUEST = 8_000;
const FREE_TIER_DELAY_MS = 61_000;

async function main() {
  const all = process.argv.includes("--all");
  const host = new URL(process.env.DATABASE_URL ?? "").hostname;

  // `embedding` is Unsupported in the Prisma schema, so the filter on it needs raw SQL.
  const listings = all
    ? await prisma.listing.findMany({ select: { id: true, title: true, description: true }, orderBy: { id: "asc" } })
    : await prisma.$queryRaw<{ id: number; title: string; description: string }[]>`
        SELECT id, title, description FROM listings WHERE embedding IS NULL ORDER BY id`;

  const texts = listings.map(toEmbeddingText);
  const estimated = texts.reduce((sum, text) => sum + estimateTokens(text), 0);
  const batches = toBatches(texts, { maxTexts: MAX_TEXTS_PER_REQUEST, maxTokens: FREE_TIER_TOKENS_PER_REQUEST });
  console.log(
    `${host}: ${listings.length} listings to embed with ${EMBEDDING_MODEL}, ~${estimated} tokens (upper estimate), ${batches.length} request(s), one per minute`,
  );
  if (process.argv.includes("--dry-run") || listings.length === 0) return;

  const apiKey = process.env.VOYAGE_API_KEY;
  if (!apiKey) throw new Error("VOYAGE_API_KEY is not set");
  const embed = createVoyageEmbedder({ apiKey });

  let offset = 0;
  let totalTokens = 0;
  for (const [index, batch] of batches.entries()) {
    if (index > 0) await sleep(FREE_TIER_DELAY_MS);
    const result = await embed(batch, "document");
    const ids = listings.slice(offset, offset + batch.length).map((l) => l.id);
    const vectors = result.embeddings.map(toVectorLiteral);

    // One statement per batch: unnest pairs each id with its vector, so the batch is written
    // atomically (all or nothing) in a single round trip.
    await prisma.$executeRaw`
      UPDATE listings AS l
      SET embedding = v.embedding::vector, updated_at = now()
      FROM unnest(${ids}::int[], ${vectors}::text[]) AS v(id, embedding)
      WHERE l.id = v.id`;

    offset += batch.length;
    totalTokens += result.totalTokens;
    console.log(`Request ${index + 1}/${batches.length}: ${offset}/${listings.length} listings embedded`);
  }

  const missing = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT count(*) FROM listings WHERE embedding IS NULL`;
  console.log(`Voyage usage: ${totalTokens} tokens (estimated ${estimated}). Listings without embedding: ${missing[0].count}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
