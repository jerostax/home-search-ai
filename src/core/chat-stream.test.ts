import { describe, expect, it } from "vitest";
import { createNdjsonParser, describeSearch, describeSearchParts, encodeEvent, formatPrice, splitCitations } from "./chat-stream";

// fr-FR number formatting uses narrow no-break spaces: compare with plain spaces.
const plain = (s: string) => s.replace(/[\u202f\u00a0]/g, " ");

describe("createNdjsonParser", () => {
  it("returns complete lines and keeps a line split across chunks until it is complete", () => {
    const parse = createNdjsonParser();
    const line = encodeEvent({ type: "text", delta: "Bonjour" });
    expect(parse(encodeEvent({ type: "turn", turn: 1 }) + line.slice(0, 10))).toEqual([{ type: "turn", turn: 1 }]);
    expect(parse(line.slice(10))).toEqual([{ type: "text", delta: "Bonjour" }]);
    expect(parse("")).toEqual([]);
  });
});

describe("splitCitations", () => {
  it("separates text from [#id] citations", () => {
    expect(splitCitations("Voyez [#12] et [#3].")).toEqual([
      { type: "text", text: "Voyez " },
      { type: "citation", id: 12 },
      { type: "text", text: " et " },
      { type: "citation", id: 3 },
      { type: "text", text: "." },
    ]);
    expect(splitCitations("Rien")).toEqual([{ type: "text", text: "Rien" }]);
  });
});

describe("formatPrice", () => {
  it("adds per month for rentals", () => {
    expect(plain(formatPrice(350000, "SALE"))).toBe("350 000 €");
    expect(plain(formatPrice(1200, "RENT"))).toBe("1 200 € / mois");
  });
});

describe("describeSearch", () => {
  it("summarises the filters and the fuzzy query", () => {
    expect(
      plain(describeSearch({ city: "Lyon", maxPrice: 400000, minRooms: 3, hasElevator: false, query: "lumineux" })),
    ).toBe("Lyon · max 400 000 € · 3 pièces min · sans ascenseur · « lumineux »");
  });

  it("skips mistyped fields from the model and handles empty input", () => {
    expect(describeSearch({ city: 42, maxPrice: "cheap" })).toBe("toutes les annonces");
    expect(describeSearch(null)).toBe("toutes les annonces");
  });

  it("gives one part per criterion for the UI", () => {
    expect(describeSearchParts({ city: "Bordeaux", transactionType: "RENT", hasGarden: true }).map(plain)).toEqual([
      "Bordeaux",
      "location",
      "avec jardin",
    ]);
    expect(describeSearchParts("not an object")).toEqual([]);
  });
});
