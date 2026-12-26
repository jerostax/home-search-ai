import { z } from "zod";
import { EnergyClass, PropertyType, TransactionType } from "@/generated/prisma/enums";
import type { ListingBrief } from "./briefs";

// Text written by the LLM for one brief (structured output, one item per brief).
export const ListingTextSchema = z.object({
  briefId: z.number().int(),
  title: z.string().min(10).max(120),
  description: z.string().min(200).max(1500),
  address: z.string().min(5).max(120),
});
export type ListingText = z.infer<typeof ListingTextSchema>;

export const ListingTextBatchSchema = z.object({ listings: z.array(ListingTextSchema) });

// One entry of data/listings.json: the brief's facts plus the generated text.
export const ListingSeedSchema = z
  .object({
    briefId: z.number().int().positive(),
    title: z.string().min(1),
    description: z.string().min(1),
    address: z.string().min(1),
    city: z.string().min(1),
    postalCode: z.string().regex(/^\d{5}$/),
    propertyType: z.enum(PropertyType),
    transactionType: z.enum(TransactionType),
    rooms: z.number().int().min(1),
    bedrooms: z.number().int().min(0),
    bathrooms: z.number().int().min(1),
    squareMeters: z.number().int().min(9),
    price: z.number().int().positive(),
    energyClass: z.enum(EnergyClass),
    hasBalcony: z.boolean(),
    hasGarden: z.boolean(),
    hasParking: z.boolean(),
    hasPool: z.boolean(),
    hasElevator: z.boolean(),
    highlights: z.array(z.string()).min(1),
  })
  .refine((l) => l.bedrooms < l.rooms || l.rooms === 1, {
    message: "bedrooms must be fewer than rooms (rooms include the living room)",
  })
  .refine((l) => !(l.propertyType === "HOUSE" && l.hasElevator), {
    message: "a house has no elevator",
  });
export type ListingSeed = z.infer<typeof ListingSeedSchema>;

/** Merges a brief with its text; throws if the LLM answered for another brief. */
export function mergeListing(brief: ListingBrief, text: ListingText): ListingSeed {
  if (brief.briefId !== text.briefId) {
    throw new Error(`Text for brief ${text.briefId} does not match brief ${brief.briefId}`);
  }
  return ListingSeedSchema.parse({ ...brief, ...text });
}

/** The seed file stores what the database needs plus highlights; the DB row drops briefId and highlights. */
export function toListingRow(seed: ListingSeed) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { briefId, highlights, ...row } = seed;
  return row;
}

/** Throws when seeding would delete existing listings and the caller did not pass --replace. */
export function assertSeedAllowed(host: string, existing: number, args: readonly string[]): void {
  if (existing > 0 && !args.includes("--replace")) {
    throw new Error(`${host} already has ${existing} listings. Check the host, then pass --replace to delete them.`);
  }
}
