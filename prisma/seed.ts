// Loads data/listings.json into the listings table: `npx prisma db seed`.
// Replaces every listing (embeddings included), so it refuses a table that already has some unless
// asked: `npx prisma db seed -- --replace`. Without .env.development.local, the URL may be production.
import "../scripts/load-env";
import { readFileSync } from "node:fs";
import { prisma } from "../src/db/client";
import { ListingSeedSchema, assertSeedAllowed, toListingRow } from "../src/seed/listing-seed";

async function main() {
  const listings = ListingSeedSchema.array().parse(JSON.parse(readFileSync("data/listings.json", "utf8")));
  const host = new URL(process.env.DATABASE_URL ?? "").hostname;
  assertSeedAllowed(host, await prisma.listing.count(), process.argv);
  console.log(`Seeding ${listings.length} listings into ${host}`);

  await prisma.$transaction([
    prisma.listing.deleteMany(),
    prisma.listing.createMany({ data: listings.map(toListingRow) }),
  ]);
  console.log(`Done: ${await prisma.listing.count()} listings`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
