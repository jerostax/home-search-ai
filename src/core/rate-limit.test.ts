import { describe, expect, it } from "vitest";
import { type RateLimitStore, checkRateLimit, rateLimitMessage, windowStart } from "./rate-limit";

/** In-memory store with the same contract as the Postgres one. */
function fakeStore() {
  const counts = new Map<string, number>();
  const deletedBefore: Date[] = [];
  const store: RateLimitStore = {
    async increment(key, start) {
      const id = `${key}@${start.toISOString()}`;
      const count = (counts.get(id) ?? 0) + 1;
      counts.set(id, count);
      return count;
    },
    async deleteBefore(date) {
      deletedBefore.push(date);
    },
  };
  return { store, counts, deletedBefore };
}

const rules = {
  visitor: { scope: "visitor", limit: 2, windowMs: 60 * 60 * 1000 },
  visitorDay: { scope: "visitorDay", limit: 10, windowMs: 24 * 60 * 60 * 1000 },
  global: { scope: "global", limit: 3, windowMs: 24 * 60 * 60 * 1000 },
} as const;

const at = (iso: string) => new Date(iso);

describe("windowStart", () => {
  it("floors to the start of the window", () => {
    expect(windowStart(at("2026-12-19T14:37:12Z"), 60 * 60 * 1000)).toEqual(at("2026-12-19T14:00:00Z"));
    expect(windowStart(at("2026-12-19T23:59:59Z"), 24 * 60 * 60 * 1000)).toEqual(at("2026-12-19T00:00:00Z"));
  });
});

describe("checkRateLimit", () => {
  it("allows questions up to the visitor limit, then refuses until the next hour", async () => {
    const { store } = fakeStore();
    const now = at("2026-12-19T14:45:00Z");
    expect(await checkRateLimit(store, "a", now, rules)).toEqual({ allowed: true });
    expect(await checkRateLimit(store, "a", now, rules)).toEqual({ allowed: true });
    expect(await checkRateLimit(store, "a", now, rules)).toEqual({
      allowed: false,
      scope: "visitor",
      retryAfterSeconds: 15 * 60,
    });
    expect(await checkRateLimit(store, "a", at("2026-12-19T15:00:00Z"), rules)).toEqual({ allowed: true });
  });

  it("counts each visitor separately", async () => {
    const { store } = fakeStore();
    const now = at("2026-12-19T14:45:00Z");
    await checkRateLimit(store, "a", now, rules);
    await checkRateLimit(store, "a", now, rules);
    expect(await checkRateLimit(store, "b", now, rules)).toEqual({ allowed: true });
  });

  it("refuses everyone once the global daily limit is reached", async () => {
    const { store } = fakeStore();
    const now = at("2026-12-19T22:00:00Z");
    for (const visitor of ["a", "b", "c"]) expect(await checkRateLimit(store, visitor, now, rules)).toEqual({ allowed: true });
    expect(await checkRateLimit(store, "d", now, rules)).toEqual({
      allowed: false,
      scope: "global",
      retryAfterSeconds: 2 * 60 * 60,
    });
  });

  it("refuses a visitor over their daily limit without spending the global budget", async () => {
    const { store, counts } = fakeStore();
    const dayRules = { ...rules, visitorDay: { ...rules.visitorDay, limit: 2 } };
    // From midnight UTC, where the hourly and daily windows start at the same instant.
    for (const hour of ["00", "01"]) {
      expect(await checkRateLimit(store, "a", at(`2026-12-19T${hour}:00:00Z`), dayRules)).toEqual({ allowed: true });
    }
    expect(await checkRateLimit(store, "a", at("2026-12-19T22:00:00Z"), dayRules)).toEqual({
      allowed: false,
      scope: "visitorDay",
      retryAfterSeconds: 2 * 60 * 60,
    });
    expect(counts.get("global@2026-12-19T00:00:00.000Z")).toBe(2);
  });

  it("does not spend the global budget on a visitor over their limit", async () => {
    const { store, counts } = fakeStore();
    const now = at("2026-12-19T14:45:00Z");
    for (let i = 0; i < 5; i++) await checkRateLimit(store, "a", now, rules);
    expect(counts.get("global@2026-12-19T00:00:00.000Z")).toBe(2);
  });

  it("deletes expired counters on the first question of a new day only", async () => {
    const { store, deletedBefore } = fakeStore();
    await checkRateLimit(store, "a", at("2026-12-19T08:00:00Z"), rules);
    await checkRateLimit(store, "b", at("2026-12-19T09:00:00Z"), rules);
    expect(deletedBefore).toEqual([at("2026-12-17T08:00:00Z")]);
  });
});

describe("rateLimitMessage", () => {
  it("gives the visitor's wait in minutes, rounded up", () => {
    expect(rateLimitMessage({ allowed: false, scope: "visitor", retryAfterSeconds: 61 })).toBe(
      "Vous avez posé beaucoup de questions. Réessayez dans 2 min.",
    );
  });

  it("tells a visitor over their daily limit to come back tomorrow", () => {
    expect(rateLimitMessage({ allowed: false, scope: "visitorDay", retryAfterSeconds: 3600 })).toContain("demain");
  });

  it("tells everyone to come back tomorrow when the demo is out of questions", () => {
    expect(rateLimitMessage({ allowed: false, scope: "global", retryAfterSeconds: 3600 })).toContain("demain");
  });
});
