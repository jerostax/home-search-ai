import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { EnergyClass, PropertyType, TransactionType } from "@/generated/prisma/enums";
import { type EmbedTexts, toVectorLiteral } from "./embeddings";

export const AMENITIES = ["hasBalcony", "hasGarden", "hasParking", "hasPool", "hasElevator"] as const;
type Amenity = (typeof AMENITIES)[number];

// Snake-case column of each amenity. Column names cannot be query parameters, so they come from
// this fixed map, never from input.
const AMENITY_COLUMNS: Record<Amenity, string> = {
  hasBalcony: "has_balcony",
  hasGarden: "has_garden",
  hasParking: "has_parking",
  hasPool: "has_pool",
  hasElevator: "has_elevator",
};

const positiveInt = z.number().int().positive();

// Cities of the generated data set (data/listings.json). Listed in the `city` description so the LLM
// spells them as stored; not an enum, so any other city simply returns no result.
export const KNOWN_CITIES = ["Paris", "Lyon", "Marseille", "Toulouse", "Nice", "Nantes", "Bordeaux", "Lille"] as const;

const AMENITY_LABELS: Record<Amenity, string> = {
  hasBalcony: "a balcony",
  hasGarden: "a garden",
  hasParking: "a parking space",
  hasPool: "a pool",
  hasElevator: "an elevator",
};

/**
 * Hybrid search input. Exact criteria (price, rooms, amenities…) are SQL filters; `query` holds
 * the fuzzy part ("lumineux, calme, proche du métro"), ranked by embedding similarity. Validated
 * with Zod because, from step 3, the LLM fills it in: the `.describe()` texts become the tool's
 * JSON Schema, so they are written for the model.
 */
export const SearchParamsSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe(
        "Fuzzy wishes only, in French, ranked by meaning (e.g. \"lumineux, calme, proche des transports\"). " +
          "Never put numbers, cities, budgets or negations here (\"sans ascenseur\"): use the filters.",
      ),
    city: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(`City name. Listings exist only in: ${KNOWN_CITIES.join(", ")}.`),
    transactionType: z.enum(TransactionType).optional().describe("SALE (buy) or RENT."),
    propertyType: z.enum(PropertyType).optional(),
    minPrice: positiveInt.optional().describe("Euros: total price for SALE, monthly rent for RENT."),
    maxPrice: positiveInt.optional().describe("Euros: total price for SALE, monthly rent for RENT."),
    minRooms: positiveInt.optional().describe("Main rooms, French \"pièces\" (a T3 has 3)."),
    maxRooms: positiveInt.optional(),
    minBedrooms: z.number().int().nonnegative().optional(),
    minSquareMeters: positiveInt.optional(),
    // true: must have it; false: must not have it; absent: no preference.
    ...Object.fromEntries(
      AMENITIES.map((a) => [
        a,
        z
          .boolean()
          .optional()
          .describe(`true: must have ${AMENITY_LABELS[a]}; false: must not; omit if the user does not say.`),
      ]),
    ) as Record<Amenity, z.ZodOptional<z.ZodBoolean>>,
    limit: z.number().int().min(1).max(20).default(5).describe("Number of listings to return."),
  })
  .refine((p) => p.minPrice === undefined || p.maxPrice === undefined || p.minPrice <= p.maxPrice, {
    message: "minPrice must not exceed maxPrice",
  })
  .refine((p) => p.minRooms === undefined || p.maxRooms === undefined || p.minRooms <= p.maxRooms, {
    message: "minRooms must not exceed maxRooms",
  });
export type SearchParams = z.input<typeof SearchParamsSchema>;
type ValidSearchParams = z.output<typeof SearchParamsSchema>;

/** WHERE conditions for the exact criteria; every value is a query parameter. */
export function buildFilters(p: ValidSearchParams): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [];
  // Case-insensitive: "lyon" and "Lyon" both match.
  if (p.city !== undefined) conditions.push(Prisma.sql`lower(city) = lower(${p.city})`);
  // Enum columns: compare as text so the parameter needs no enum cast.
  if (p.transactionType !== undefined) conditions.push(Prisma.sql`transaction_type::text = ${p.transactionType}`);
  if (p.propertyType !== undefined) conditions.push(Prisma.sql`property_type::text = ${p.propertyType}`);
  if (p.minPrice !== undefined) conditions.push(Prisma.sql`price >= ${p.minPrice}`);
  if (p.maxPrice !== undefined) conditions.push(Prisma.sql`price <= ${p.maxPrice}`);
  if (p.minRooms !== undefined) conditions.push(Prisma.sql`rooms >= ${p.minRooms}`);
  if (p.maxRooms !== undefined) conditions.push(Prisma.sql`rooms <= ${p.maxRooms}`);
  if (p.minBedrooms !== undefined) conditions.push(Prisma.sql`bedrooms >= ${p.minBedrooms}`);
  if (p.minSquareMeters !== undefined) conditions.push(Prisma.sql`square_meters >= ${p.minSquareMeters}`);
  for (const amenity of AMENITIES) {
    const wanted = p[amenity];
    if (wanted !== undefined) conditions.push(Prisma.sql`${Prisma.raw(AMENITY_COLUMNS[amenity])} = ${wanted}`);
  }
  return conditions;
}

/**
 * The whole query. With a query vector: filter, then rank by cosine distance (`<=>`, 0 = same
 * direction), returning similarity = 1 - distance. Without one: filter only, cheapest first.
 */
export function buildSearchQuery(p: ValidSearchParams, queryVector: number[] | null): Prisma.Sql {
  const conditions = buildFilters(p);
  if (queryVector) conditions.push(Prisma.sql`embedding IS NOT NULL`);
  const where = conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.empty;

  const vector = queryVector ? toVectorLiteral(queryVector) : null;
  const similarity = vector ? Prisma.sql`1 - (embedding <=> ${vector}::vector)` : Prisma.sql`NULL::float8`;
  // ORDER BY must be the bare distance expression for Postgres to be able to use the HNSW index.
  const orderBy = vector ? Prisma.sql`embedding <=> ${vector}::vector` : Prisma.sql`price ASC, id ASC`;

  return Prisma.sql`
    SELECT id, title, description, city, price, rooms, bedrooms,
      square_meters AS "squareMeters", property_type::text AS "propertyType",
      transaction_type::text AS "transactionType", energy_class::text AS "energyClass",
      has_balcony AS "hasBalcony", has_garden AS "hasGarden", has_parking AS "hasParking",
      has_pool AS "hasPool", has_elevator AS "hasElevator",
      ${similarity} AS similarity
    FROM listings
    ${where}
    ORDER BY ${orderBy}
    LIMIT ${p.limit}`;
}

// Raw SQL rows are not typed by Prisma: validate them, so a wrong alias fails here and not in the UI.
export const SearchResultSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  description: z.string(),
  city: z.string(),
  price: z.number().int(),
  rooms: z.number().int(),
  bedrooms: z.number().int(),
  squareMeters: z.number().int(),
  propertyType: z.enum(PropertyType),
  transactionType: z.enum(TransactionType),
  energyClass: z.enum(EnergyClass),
  hasBalcony: z.boolean(),
  hasGarden: z.boolean(),
  hasParking: z.boolean(),
  hasPool: z.boolean(),
  hasElevator: z.boolean(),
  // Cosine similarity to the query (1 = same meaning), null when there is no query text.
  similarity: z.number().nullable(),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export type SearchDeps = {
  queryRaw: (query: Prisma.Sql) => Promise<unknown[]>;
  embed: EmbedTexts;
};

/** Validates the params, embeds the query text if any, runs the hybrid query. */
export async function searchListings(deps: SearchDeps, params: SearchParams): Promise<SearchResult[]> {
  const p = SearchParamsSchema.parse(params);
  const queryVector = p.query ? (await deps.embed([p.query], "query")).embeddings[0] : null;
  const rows = await deps.queryRaw(buildSearchQuery(p, queryVector));
  return SearchResultSchema.array().parse(rows);
}
