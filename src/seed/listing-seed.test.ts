import { describe, expect, it } from "vitest";
import { buildBriefs } from "./briefs";
import { mergeListing, assertSeedAllowed, toListingRow } from "./listing-seed";

const [brief] = buildBriefs(1, 42);
const text = {
  briefId: brief.briefId,
  title: "Appartement lumineux proche du centre",
  description: "Un appartement fictif. ".repeat(12),
  address: "12 rue des Lilas",
};

describe("mergeListing", () => {
  it("combines the brief's facts with the generated text", () => {
    const listing = mergeListing(brief, text);
    expect(listing).toMatchObject({ ...brief, ...text });
  });

  it("rejects text written for another brief", () => {
    expect(() => mergeListing(brief, { ...text, briefId: brief.briefId + 1 })).toThrow(/does not match/);
  });

  it("rejects a house with an elevator", () => {
    expect(() =>
      mergeListing({ ...brief, propertyType: "HOUSE", hasElevator: true }, text),
    ).toThrow(/elevator/);
  });

  it("rejects a postal code that lost its leading zero", () => {
    expect(() => mergeListing({ ...brief, postalCode: "6000" }, text)).toThrow();
  });
});

describe("toListingRow", () => {
  it("drops the fields the database does not store", () => {
    const row = toListingRow(mergeListing(brief, text));
    expect(row).not.toHaveProperty("briefId");
    expect(row).not.toHaveProperty("highlights");
    expect(row).toHaveProperty("postalCode", brief.postalCode);
  });
});

describe("assertSeedAllowed", () => {
  it("refuses to delete existing listings unless --replace is passed", () => {
    expect(() => assertSeedAllowed("db.example", 300, [])).toThrow("db.example already has 300 listings");
    expect(() => assertSeedAllowed("db.example", 300, ["--replace"])).not.toThrow();
    expect(() => assertSeedAllowed("db.example", 0, [])).not.toThrow();
  });
});
