# home-search-ai

Natural-language search assistant over fictional real estate listings.
Ask *"bright 3-room flat near the metro, under €600k"* and get matching listings, each answer citing the listings it comes from.

> Work in progress. The demo link and results will be added as the project moves forward.

## What it demonstrates
- **Tool use** with the Claude API: the question becomes structured search calls.
- **Hybrid retrieval**: SQL filters for hard constraints (price, rooms) plus vector similarity (pgvector) for fuzzy ones ("bright", "quiet").
- **Structured output** validated with Zod, **streaming** answers, **guardrails** against made-up facts.
- **Evals** run in CI, with cost and latency tracked per request.

## Stack
Next.js (TypeScript) on Vercel · Anthropic SDK · Voyage AI embeddings · PostgreSQL + pgvector on Neon · Prisma · Zod · Vitest

## Project layout
- `src/core/`: framework-agnostic AI core (pure, tested functions)
- `src/app/`: Next.js UI and the `/api/ask` route
- `src/server/`: server-only wiring of the core to the real clients (Anthropic, Voyage, Prisma) and the rate limit store
- `docs/decisions/`: why each technical choice was made

## Getting started
Requires Node.js 24.

```bash
npm install
npm run dev
```

Checks: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.

On Vercel, `vercel.json` runs `prisma migrate deploy` before the build: every deployment applies pending migrations to its own database (one Neon branch per preview, the main branch in production). A failed migration fails the deployment, so the previous one keeps serving.

Data (needs `DATABASE_URL` and `VOYAGE_API_KEY`; use a development database branch):

```bash
npx prisma migrate deploy                      # create the tables
npx prisma db seed                             # load the 300 fictional listings
npx tsx scripts/embed-listings.ts --dry-run    # listings and estimated tokens, no API call
npx tsx scripts/embed-listings.ts              # embed listings that have no embedding yet
npx tsx scripts/search-listings.ts '{"query":"lumineux et calme","city":"Lyon","maxPrice":400000}'
npx tsx scripts/ask.ts "Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €"   # needs ANTHROPIC_API_KEY
```

Evals (same variables plus `ANTHROPIC_API_KEY`, against the development branch): `npx tsx scripts/eval.ts` runs the 15 cases of `evals/cases.ts` through the real agent, grades each answer by code and prints pass rate, latency and cost; add case ids to run only those. The `Evals` workflow runs them on pull requests that touch the agent (see [ADR 0008](docs/decisions/0008-code-graded-evals-in-ci.md)).

With the data in place, `npm run dev` serves the chat page: the answer streams in, with the searches Claude ran and the listings it cites. `POST /api/ask` with `{"question": "..."}` returns the same events as NDJSON (see [ADR 0007](docs/decisions/0007-ndjson-streaming-chat.md)). The route allows 10 questions per hour per visitor and 300 per day in total, counted in Postgres; over a limit it answers `429` with `Retry-After` (see [ADR 0009](docs/decisions/0009-postgres-rate-limit.md)).

## License
MIT. All listings are fictional.
