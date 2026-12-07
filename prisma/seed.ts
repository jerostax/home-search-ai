// Loads data/listings.json into the listings table: `npx prisma db seed`.
// Replaces every listing (embeddings included), so run it on a dev or preview branch.
import "../scripts/load-env";
import { readFileSync } from "node:fs";
import { prisma } from "../src/db/client";
import { ListingSeedSchema, toListingRow } from "../src/seed/listing-seed";

async function main() {
  const listings = ListingSeedSchema.array().parse(JSON.parse(readFileSync("data/listings.json", "utf8")));
  const host = new URL(process.env.DATABASE_URL ?? "").hostname;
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
