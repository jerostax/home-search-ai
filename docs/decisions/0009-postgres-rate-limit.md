# 0009 — Rate limit of the public demo in Postgres

Date: 2026-12-19 · Status: accepted

## Context
`POST /api/ask` is public: each question is a few Claude requests and Voyage searches (about $0.0007). The Anthropic workspace cap ($10/month) bounds the bill, but a script hammering the route would use the cap up and take the demo down for everyone. Vercel functions share no memory between instances, so the counters need a shared store.

## Decision
- **Two fixed-window limits** (`src/core/rate-limit.ts`, unit-tested): 10 questions per hour per visitor (fairness) and 300 questions per day in total (keeps the demo up: rotating IPs gets around the first limit, not the second). The visitor counter is checked first, so a visitor over their limit does not spend the global budget.
- **Counters in a Postgres table** `rate_limits` (key, window start, count), on the Neon database the app already uses. One atomic `INSERT … ON CONFLICT DO UPDATE … RETURNING count` per counter: concurrent questions cannot read the same value (checked: 12 parallel increments on `dev` returned 1 to 12).
- **Visitor = SHA-256 of the client IP** (`x-forwarded-for`, which Vercel overwrites with the real client IP). Counters older than two days are deleted by the first question of each day.
- **Route**: checked after input validation and before any paid call. Refused → `429` with `Retry-After` and a French message; store unavailable → `503` (fail closed).

**Update 2026-12-26 (security review)**: at 10 per hour, one IP could still take 240 of the 300 daily questions. A third limit, 30 questions per day per visitor, is checked between the two others.

## Options considered
- **In-memory counter**: each serverless instance has its own, so the limit is not enforced.
- **Upstash Redis** (`@upstash/ratelimit`): the standard tool, sliding windows built in, free up to 500K commands/month. One more provider, account and set of keys for a few dozen questions a day.
- **Vercel WAF rate limiting**: no code, but one rule per project on Hobby, per IP only (no global budget), configured by hand. Can still be added in front as an extra layer.
- **Sliding window**: smoother, but a fixed window letting up to twice the limit through at a window boundary does not matter here.
- **Salted/HMAC hash of the IP**: an unsalted SHA-256 of an IPv4 can be reversed by brute force. Accepted for a demo with a two-day retention; an HMAC with a secret key is the upgrade if it matters.

## Consequences
- One extra round trip to Neon (same region) per question, before the agent starts.
- The limits are constants in `RATE_LIMITS`: changing them is a code change and a deploy.
- At higher traffic, Redis becomes the better store: the core only depends on the `RateLimitStore` interface.
