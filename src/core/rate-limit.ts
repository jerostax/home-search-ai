// Rate limit of the public demo: a per-visitor limit (fairness) and a global daily limit (keeps the
// demo up: rotating IPs gets around the first one, not the second). Fixed windows, counters kept in a
// shared store because serverless instances share no memory.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type RateLimitRule = { scope: "visitor" | "global"; limit: number; windowMs: number };

export const RATE_LIMITS = {
  visitor: { scope: "visitor", limit: 10, windowMs: HOUR_MS },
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
 * Counts one question for `visitorId` and says whether it may go through. The visitor counter goes
 * first: a visitor over their limit does not use up the global budget. The first question of a new
 * global window deletes the expired counters, so cleanup runs about once a day without a cron.
 */
export async function checkRateLimit(
  store: RateLimitStore,
  visitorId: string,
  now: Date,
  rules: { visitor: RateLimitRule; global: RateLimitRule } = RATE_LIMITS,
): Promise<RateLimitDecision> {
  const visitorCount = await store.increment(`visitor:${visitorId}`, windowStart(now, rules.visitor.windowMs));
  if (visitorCount > rules.visitor.limit) {
    return { allowed: false, scope: "visitor", retryAfterSeconds: retryAfterSeconds(now, rules.visitor) };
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
  const minutes = Math.ceil(decision.retryAfterSeconds / 60);
  return `Vous avez posé beaucoup de questions. Réessayez dans ${minutes} min.`;
}
