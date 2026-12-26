// Rate limit of the public demo: hourly and daily limits per visitor (fairness: one visitor cannot use
// up the day) and a global daily limit (keeps the demo up: rotating IPs gets around the first two, not
// the third). Fixed windows, counters kept in a
// shared store because serverless instances share no memory.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type RateLimitRule = { scope: "visitor" | "visitorDay" | "global"; limit: number; windowMs: number };

export const RATE_LIMITS = {
  visitor: { scope: "visitor", limit: 10, windowMs: HOUR_MS },
  visitorDay: { scope: "visitorDay", limit: 30, windowMs: DAY_MS },
  global: { scope: "global", limit: 300, windowMs: DAY_MS },
} as const satisfies Record<string, RateLimitRule>;

// Counters older than this are deleted: past windows are useless, and visitor keys are personal data.
export const RETENTION_MS = 2 * DAY_MS;

export interface RateLimitStore {
  /** Adds one to the counter of (key, windowStart), creating it at 1, and returns the new value atomically. */
  increment(key: string, windowStart: Date): Promise<number>;
  /** Deletes the counters of windows that started before `date`. */
  deleteBefore(date: Date): Promise<void>;
}

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; scope: RateLimitRule["scope"]; retryAfterSeconds: number };

/** Start of the fixed window containing `now` (windows are aligned on the Unix epoch, so in UTC). */
export function windowStart(now: Date, windowMs: number): Date {
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}

function retryAfterSeconds(now: Date, rule: RateLimitRule): number {
  const end = windowStart(now, rule.windowMs).getTime() + rule.windowMs;
  return Math.max(1, Math.ceil((end - now.getTime()) / 1000));
}

/**
 * Counts one question for `visitorId` and says whether it may go through. The visitor counters
 * go first: a visitor over a limit does not use up the global budget. The first question of a new
 * global window deletes the expired counters, so cleanup runs about once a day without a cron.
 */
export async function checkRateLimit(
  store: RateLimitStore,
  visitorId: string,
  now: Date,
  rules: Record<keyof typeof RATE_LIMITS, RateLimitRule> = RATE_LIMITS,
): Promise<RateLimitDecision> {
  const visitorCount = await store.increment(`visitor:${visitorId}`, windowStart(now, rules.visitor.windowMs));
  if (visitorCount > rules.visitor.limit) {
    return { allowed: false, scope: "visitor", retryAfterSeconds: retryAfterSeconds(now, rules.visitor) };
  }

  // Its own key: at midnight UTC the hour and the day start together and would share one counter.
  const visitorDayCount = await store.increment(`visitor-day:${visitorId}`, windowStart(now, rules.visitorDay.windowMs));
  if (visitorDayCount > rules.visitorDay.limit) {
    return { allowed: false, scope: "visitorDay", retryAfterSeconds: retryAfterSeconds(now, rules.visitorDay) };
  }

  const globalCount = await store.increment("global", windowStart(now, rules.global.windowMs));
  if (globalCount === 1) await store.deleteBefore(new Date(now.getTime() - RETENTION_MS));
  if (globalCount > rules.global.limit) {
    return { allowed: false, scope: "global", retryAfterSeconds: retryAfterSeconds(now, rules.global) };
  }
  return { allowed: true };
}

/** French message for a refused question; the visitor's wait is rounded up to the minute. */
export function rateLimitMessage(decision: Extract<RateLimitDecision, { allowed: false }>): string {
  if (decision.scope === "global") {
    return "La démo a atteint sa limite de questions pour aujourd'hui. Réessayez demain.";
  }
  if (decision.scope === "visitorDay") {
    return "Vous avez atteint votre limite de questions pour aujourd'hui. Réessayez demain.";
  }
  const minutes = Math.ceil(decision.retryAfterSeconds / 60);
  return `Vous avez posé beaucoup de questions. Réessayez dans ${minutes} min.`;
}
