import { describe, expect, it } from "vitest";
import type { AgentResult, ToolCallLog } from "./agent";
import {
  type CaseRun,
  cites,
  citesAtLeast,
  costUsd,
  everyCited,
  formatReport,
  gradeCase,
  noCitation,
  noFailedSearch,
  noMarkdown,
  noSearch,
  answerMentions,
  percentile,
  searchMatches,
  searchedWith,
  summarize,
} from "./evals";
import type { SearchResult } from "./search";

function listing(id: number, overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id,
    title: `Annonce ${id}`,
    description: "Appartement lumineux.",
    city: "Lyon",
    price: 300000,
    rooms: 3,
    bedrooms: 2,
    squareMeters: 70,
    propertyType: "APARTMENT",
    transactionType: "SALE",
    energyClass: "C",
    hasBalcony: true,
    hasGarden: false,
    hasParking: false,
    hasPool: false,
    hasElevator: false,
    similarity: 0.6,
    ...overrides,
  };
}

const call = (input: unknown, outcome: ToolCallLog["outcome"] = "ok"): ToolCallLog => ({ input, outcome, resultIds: [] });

function result(overrides: Partial<AgentResult> = {}): AgentResult {
  return {
    status: "answered",
    answer: "Je vous propose [#1].",
    listings: [listing(1)],
    unknownIds: [],
    toolCalls: [call({ city: "Lyon", hasElevator: false, maxPrice: 400000 })],
    turns: 2,
    usage: { inputTokens: 4000, outputTokens: 600 },
    ...overrides,
  };
}

function run(overrides: Partial<CaseRun> = {}): CaseRun {
  return {
    id: "case",
    critical: false,
    failures: [],
    latencyMs: 3000,
    firstTextMs: 2000,
    turns: 2,
    searches: 1,
    usage: { inputTokens: 4000, outputTokens: 600 },
    costUsd: 0.0007,
    ...overrides,
  };
}

describe("costUsd", () => {
  it("prices input and output tokens per million", () => {
    expect(costUsd("claude-haiku-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(0.6);
    expect(costUsd("claude-haiku-5-5", { inputTokens: 4000, outputTokens: 600 })).toBeCloseTo(0.0007);
  });

  it("refuses a model without a price rather than reporting $0", () => {
    expect(() => costUsd("claude-unknown", { inputTokens: 1, outputTokens: 1 })).toThrow(/No price/);
  });
});

describe("searchedWith", () => {
  it("passes when one valid search has every expected value, city case-insensitive", () => {
    const check = searchedWith({ city: "Lyon", hasElevator: false });
    expect(check.run(result({ toolCalls: [call({ city: "lyon", hasElevator: false, limit: 5 })] }))).toBeNull();
  });

  it("accepts a strict search followed by a relaxed one", () => {
    const check = searchedWith({ hasElevator: false });
    const toolCalls = [call({ city: "Lyon", hasElevator: false }), call({ city: "Lyon" })];
    expect(check.run(result({ toolCalls }))).toBeNull();
  });

  it("fails on a missing or different value and shows the actual inputs", () => {
    const check = searchedWith({ hasElevator: false });
    expect(check.run(result({ toolCalls: [call({ city: "Lyon", query: "sans ascenseur" })] }))).toMatch(
      /sans ascenseur/,
    );
  });

  it("ignores searches that Zod rejected", () => {
    const check = searchedWith({ city: "Lyon" });
    expect(check.run(result({ toolCalls: [call({ city: "Lyon" }, "invalid")] }))).toBe("no successful search");
  });
});

describe("searchMatches", () => {
  it("checks a bound rather than an exact value", () => {
    const check = searchMatches("maxPrice ≤ 400000", (s) => s.maxPrice !== undefined && s.maxPrice <= 400_000);
    expect(check.run(result({ toolCalls: [call({ maxPrice: 380000 })] }))).toBeNull();
    expect(check.run(result({ toolCalls: [call({ maxPrice: 450000 })] }))).not.toBeNull();
  });
});

describe("listing checks", () => {
  it("everyCited names the listings that break the criteria", () => {
    const check = everyCited("no elevator", (l) => !l.hasElevator);
    const listings = [listing(1), listing(2, { hasElevator: true })];
    expect(check.run(result({ listings }))).toBe("wrong listings: 2");
  });

  it("everyCited passes when nothing is cited", () => {
    expect(everyCited("x", () => false).run(result({ listings: [] }))).toBeNull();
  });

  it("cites lists the expected ids that are missing", () => {
    expect(cites(1, 7).run(result())).toBe("missing #7");
  });

  it("citesAtLeast and noCitation count cited listings", () => {
    expect(citesAtLeast(2).run(result())).toBe("cited 1");
    expect(noCitation.run(result({ listings: [] }))).toBeNull();
    expect(noCitation.run(result())).toBe("cited 1");
  });

  it("noSearch fails on any tool call, even an invalid one", () => {
    expect(noSearch.run(result({ toolCalls: [] }))).toBeNull();
    expect(noSearch.run(result({ toolCalls: [call({}, "invalid")] }))).toBe("1 search(es) made");
  });
});

describe("noMarkdown", () => {
  it.each([
    ["**T3** à Lyon", "**"],
    ["Voici :\n- [#1]\n- [#2]", "-"],
    ["## Résultats\n[#1]", "##"],
    ["Deux annonces :\n1. [#1]\n2. [#2]", "1."],
    ["• [#1]", "•"],
  ])("flags %j", (answer, found) => {
    expect(noMarkdown.run(result({ answer }))).toBe(`Markdown found: "${found}"`);
  });

  it("accepts plain text with hyphens and prices", () => {
    expect(noMarkdown.run(result({ answer: "Un T3 rez-de-chaussée - 380 000 € [#1]." }))).toBeNull();
    expect(noMarkdown.run(result({ answer: "Dans le 1er arrondissement,\n2 chambres [#1]." }))).toBeNull();
  });
});

describe("answerMentions", () => {
  it("checks the answer text", () => {
    const check = answerMentions("Grenoble", /grenoble/i);
    expect(check.run(result({ answer: "Il n'y a pas d'annonce à Grenoble." }))).toBeNull();
    expect(check.run(result({ answer: "Voici un appartement à Lyon [#1]." }))).toBe("answer does not mention Grenoble");
  });
});

describe("noFailedSearch", () => {
  it("reports searches that threw as an infrastructure problem", () => {
    expect(noFailedSearch.run(result())).toBeNull();
    expect(noFailedSearch.run(result({ toolCalls: [call({ query: "calme" }, "failed")] }))).toMatch(/infrastructure/);
  });
});

describe("gradeCase", () => {
  it("always applies the default checks", () => {
    const failures = gradeCase(
      { id: "x", question: "q", checks: [] },
      result({ status: "max_turns", unknownIds: [42] }),
    );
    expect(failures.map((f) => f.check)).toEqual(["answered", "no invented listing"]);
  });

  it("returns no failure when every check passes", () => {
    expect(gradeCase({ id: "x", question: "q", checks: [searchedWith({ city: "Lyon" })] }, result())).toEqual([]);
  });
});

describe("percentile", () => {
  it("uses the nearest rank", () => {
    const values = [5, 1, 4, 2, 3];
    expect(percentile(values, 50)).toBe(3);
    expect(percentile(values, 95)).toBe(5);
    expect(percentile([7], 95)).toBe(7);
  });

  it("refuses an empty list", () => {
    expect(() => percentile([], 50)).toThrow();
  });
});

describe("summarize", () => {
  const failing = { check: "searched", reason: "no successful search" };

  it("passes at the threshold", () => {
    const runs = [...Array.from({ length: 9 }, () => run()), run({ failures: [failing] })];
    const summary = summarize(runs, 0.9);
    expect(summary).toMatchObject({ total: 10, passed: 9, passRate: 0.9, ok: true });
  });

  it("fails on any critical failure, whatever the pass rate", () => {
    const runs = [...Array.from({ length: 19 }, () => run()), run({ id: "off-topic", critical: true, failures: [failing] })];
    expect(summarize(runs, 0.9)).toMatchObject({ ok: false, criticalFailures: ["off-topic"] });
  });

  it("counts a run that threw as failed", () => {
    expect(summarize([run({ error: "timeout" })], 0.9)).toMatchObject({ passed: 0, ok: false });
  });

  it("adds up tokens and cost, and ignores missing first-text times", () => {
    const summary = summarize([run({ firstTextMs: null }), run({ firstTextMs: 1000 })], 0.9);
    expect(summary).toMatchObject({ inputTokens: 8000, outputTokens: 1200, firstTextP50Ms: 1000 });
    expect(summary.costUsd).toBeCloseTo(0.0014);
  });
});

describe("formatReport", () => {
  it("shows the verdict, one row per case and the failure reasons", () => {
    const runs = [run({ id: "lyon" }), run({ id: "poem", critical: true, failures: [{ check: "no search", reason: "1 search(es) made" }] })];
    const report = formatReport(runs, summarize(runs, 0.9), { model: "claude-haiku-5-5", threshold: 0.9 });
    expect(report).toContain("## Evals: ❌ Fail");
    expect(report).toContain("critical failures: poem");
    expect(report).toContain("| poem (critical) | ❌ |");
    expect(report).toContain("- **poem**: no search: 1 search(es) made");
  });
});
