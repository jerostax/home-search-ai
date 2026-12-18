import { describe, expect, it, vi } from "vitest";
import { EMBEDDING_DIMENSIONS } from "./embeddings";
import { SearchParamsSchema, buildSearchQuery, searchListings, type SearchParams } from "./search";

const parse = (params: SearchParams) => SearchParamsSchema.parse(params);
const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.01);
const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();

const row = {
  id: 7,
  title: "T3 lumineux",
  description: "Un appartement fictif.",
  city: "Lyon",
  price: 350000,
  rooms: 3,
  bedrooms: 2,
  squareMeters: 64,
  propertyType: "APARTMENT",
  transactionType: "SALE",
  energyClass: "C",
  hasBalcony: true,
  hasGarden: false,
  hasParking: false,
  hasPool: false,
  hasElevator: true,
  similarity: 0.82,
};

describe("SearchParamsSchema", () => {
  it("defaults the limit to 5", () => {
    expect(parse({}).limit).toBe(5);
  });

  it("rejects a minimum price above the maximum", () => {
    expect(() => parse({ minPrice: 500000, maxPrice: 300000 })).toThrow(/minPrice/);
  });

  it("rejects an unknown transaction type", () => {
    expect(() => parse({ transactionType: "LEASE" as never })).toThrow();
  });

  it("caps the limit at 20", () => {
    expect(() => parse({ limit: 50 })).toThrow();
  });
});

describe("buildSearchQuery", () => {
  it("without criteria: no WHERE, cheapest first", () => {
    const query = buildSearchQuery(parse({}), null);
    expect(oneLine(query.text)).not.toContain("WHERE");
    expect(oneLine(query.text)).toContain("ORDER BY price ASC, id ASC LIMIT $1");
    expect(query.values).toEqual([5]);
  });

  it("turns every criterion into a parameterised condition", () => {
    const query = buildSearchQuery(
      parse({ city: "Lyon", transactionType: "SALE", maxPrice: 600000, minRooms: 3, hasElevator: true, hasGarden: false }),
      null,
    );
    const text = oneLine(query.text);
    expect(text).toContain(
      "WHERE lower(city) = lower($1) AND transaction_type::text = $2 AND price <= $3 AND rooms >= $4 AND has_garden = $5 AND has_elevator = $6",
    );
    expect(query.values).toEqual(["Lyon", "SALE", 600000, 3, false, true, 5]);
  });

  it("never puts input values in the SQL text", () => {
    const query = buildSearchQuery(parse({ city: "Lyon'; DROP TABLE listings; --" }), null);
    expect(query.text).not.toContain("DROP TABLE");
    expect(query.values).toContain("Lyon'; DROP TABLE listings; --");
  });

  it("with a query vector: skips unembedded listings and ranks by cosine distance", () => {
    const query = buildSearchQuery(parse({ maxPrice: 600000 }), vector);
    const text = oneLine(query.text);
    expect(text).toContain("1 - (embedding <=> $1::vector) AS similarity");
    expect(text).toContain("WHERE price <= $2 AND embedding IS NOT NULL");
    expect(text).toContain("ORDER BY embedding <=> $3::vector LIMIT $4");
    expect(query.values[0]).toMatch(/^\[0\.01,/);
  });
});

describe("searchListings", () => {
  it("embeds the query text as a query, then returns validated rows", async () => {
    const embed = vi.fn(async () => ({ embeddings: [vector], totalTokens: 4 }));
    const queryRaw = vi.fn(async () => [row]);

    const results = await searchListings({ embed, queryRaw }, { query: "lumineux et calme", city: "Lyon" });

    expect(embed).toHaveBeenCalledWith(["lumineux et calme"], "query");
    expect(results).toEqual([row]);
  });

  it("does not call the embedding API without query text", async () => {
    const embed = vi.fn();
    await searchListings({ embed, queryRaw: async () => [] }, { city: "Lyon" });
    expect(embed).not.toHaveBeenCalled();
  });

  it("fails on a row that does not match the result schema", async () => {
    const queryRaw = async () => [{ ...row, price: "350000" }];
    await expect(searchListings({ embed: vi.fn(), queryRaw }, {})).rejects.toThrow();
  });
});
