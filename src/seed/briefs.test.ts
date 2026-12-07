import { describe, expect, it } from "vitest";
import { buildBriefs, CITIES } from "./briefs";

const briefs = buildBriefs(300, 42);

describe("buildBriefs", () => {
  it("is deterministic for a given seed", () => {
    expect(buildBriefs(300, 42)).toEqual(briefs);
    expect(buildBriefs(300, 7)).not.toEqual(briefs);
  });

  it("numbers briefs from 1", () => {
    expect(briefs.map((b) => b.briefId)).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
  });

  it("uses a postal code of the listing's city", () => {
    for (const b of briefs) {
      const city = CITIES.find((c) => c.name === b.city)!;
      expect(city.postalCodes).toContain(b.postalCode);
    }
  });

  it("keeps rooms, bedrooms and surface consistent", () => {
    for (const b of briefs) {
      if (b.rooms === 1) expect(b.bedrooms).toBe(0);
      else expect(b.bedrooms).toBeLessThan(b.rooms);
      expect(b.squareMeters).toBeGreaterThanOrEqual(b.rooms * 16);
    }
  });

  it("never gives a house an elevator", () => {
    expect(briefs.some((b) => b.propertyType === "HOUSE" && b.hasElevator)).toBe(false);
  });

  it("prices rentals monthly and sales in the hundreds of thousands", () => {
    const rents = briefs.filter((b) => b.transactionType === "RENT").map((b) => b.price);
    const sales = briefs.filter((b) => b.transactionType === "SALE").map((b) => b.price);
    expect(Math.max(...rents)).toBeLessThan(10_000);
    expect(Math.min(...sales)).toBeGreaterThan(40_000);
  });

  it("covers every city, both property types and both transaction types", () => {
    expect(new Set(briefs.map((b) => b.city)).size).toBe(CITIES.length);
    expect(new Set(briefs.map((b) => b.propertyType))).toEqual(new Set(["APARTMENT", "HOUSE"]));
    expect(new Set(briefs.map((b) => b.transactionType))).toEqual(new Set(["SALE", "RENT"]));
  });

  it("only promises a sea view on the coast", () => {
    for (const b of briefs.filter((x) => x.highlights.includes("vue mer"))) {
      expect(["Marseille", "Nice"]).toContain(b.city);
    }
  });
});
