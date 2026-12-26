# home-search-ai

Natural-language search assistant over fictional real estate listings.
Describe the home you want in French (*"Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €"*): Claude turns it into structured searches, and the answer cites only listings those searches returned.

**Live demo: [home-search-ai.vercel.app](https://home-search-ai.vercel.app)** (300 fictional listings in 8 French cities, interface in French).

![The answer to "Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €": the criteria Claude extracted as tags, an answer citing two listings, and their cards](docs/screenshot.png)

## What it demonstrates
- **Tool use** with the Claude API: a hand-written loop where Claude Haiku calls a `search_listings` tool; its parameters are validated with Zod and errors go back to the model so it can correct itself ([ADR 0006](docs/decisions/0006-haiku-5-5-tool-loop.md)).
- **Hybrid retrieval**: SQL filters for hard constraints (city, budget, rooms, "no elevator") plus pgvector cosine similarity for fuzzy wishes ("bright", "quiet") ([ADR 0004](docs/decisions/0004-prisma-7-raw-sql-vectors.md), [ADR 0005](docs/decisions/0005-voyage-4-lite.md)).
- **Grounded answers**: every `[#id]` the answer cites is checked against the ids the searches returned; an unknown id triggers one correction request, then is removed before display.
- **Streaming**: the searches, the answer text and the final result reach the page as NDJSON events ([ADR 0007](docs/decisions/0007-ndjson-streaming-chat.md)).
- **Evals in CI** with cost and latency, graded by code rather than by another LLM ([ADR 0008](docs/decisions/0008-code-graded-evals-in-ci.md)).
- **A protected public endpoint**: per-visitor and global rate limits counted in Postgres ([ADR 0009](docs/decisions/0009-postgres-rate-limit.md)).
- **An MCP server**: the same search as a tool for any MCP client, such as Claude Code ([ADR 0010](docs/decisions/0010-local-mcp-server.md)).

## How a question flows
1. `POST /api/ask` validates the question (3 to 500 characters), then checks the rate limits, before any paid call.
2. The agent sends the question and the `search_listings` tool to Claude Haiku 5.5. Claude answers with a tool call: city, budget, rooms, amenities as filters, the fuzzy part as a text query.
3. The search embeds the text query with Voyage `voyage-4-lite`, filters in SQL and ranks by cosine distance (pgvector on Neon).
4. Results go back to Claude, which may search again (5 requests at most) or write the answer, citing listings as `[#id]`.
5. The citation guardrail checks every id; the page shows the criteria of each search, the answer and the cited listings.

## Results
The 15 eval cases in [`evals/cases.ts`](evals/cases.ts) run the real agent (Claude, Voyage, a development copy of the database) on negations, budgets, rent vs sale, amenities, fuzzy wishes, missing cities, off-topic requests and a prompt injection. Graders read the agent's trace: the filters it searched with and the data of every listing it cites.

| Runs | Passed | Latency p50 / p95 | First text p50 | Cost per question |
|---|---|---|---|---|
| 2 local (2026-12-26) | 15/15 twice | 3.5 to 4.0 s / 5.9 to 6.7 s | 2.1 s | $0.0007 |

The gate is a 90% pass rate plus three critical cases that must always pass (two off-topic refusals and the injected citation), so one flaky case does not fail the job.

The evals have already uncovered a real problem. Two cases that failed now and then led to a closer look at the injected citation: after the guardrail asked for a correction, the model sometimes repeated the invented id and apologised to the user for a mistake they had never seen. The system prompt and the correction message were rewritten ([#12](https://github.com/jerostax/home-search-ai/pull/12)). Removing the "no Markdown" rule from the system prompt drops the affected cases to 0/4, which shows the evals catch a real regression.

## Stack
Next.js 16 (TypeScript) on Vercel · Anthropic SDK (Claude Haiku 5.5) · Voyage AI embeddings · PostgreSQL + pgvector on Neon · Prisma 7 · Zod · Vitest · GitHub Actions

## Project layout
- `src/core/`: framework-agnostic AI core (pure, tested functions): search, embeddings, agent loop, guardrails, evals, rate limit
- `src/app/`: Next.js UI and the `/api/ask` route
- `src/server/`: server-only wiring of the core to the real clients (Anthropic, Voyage, Prisma) and the rate limit store
- `evals/`, `scripts/`: eval cases, and command-line tools to seed, embed, search, ask and run the evals
- `docs/decisions/`: why each technical choice was made ([index](docs/decisions/README.md))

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
npx prisma db seed                             # load the 300 fictional listings (add `-- --replace` to reload)
npx tsx scripts/embed-listings.ts --dry-run    # listings and estimated tokens, no API call
npx tsx scripts/embed-listings.ts              # embed listings that have no embedding yet
npx tsx scripts/search-listings.ts '{"query":"lumineux et calme","city":"Lyon","maxPrice":400000}'
npx tsx scripts/ask.ts "Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €"   # needs ANTHROPIC_API_KEY
```

Evals (same variables plus `ANTHROPIC_API_KEY`, against the development branch): `npx tsx scripts/eval.ts` runs the 15 cases through the real agent, grades each answer by code and prints pass rate, latency and cost; add case ids to run only those. The `Evals` workflow runs them on pull requests that touch the agent.

With the data in place, `npm run dev` serves the chat page. `POST /api/ask` with `{"question": "..."}` returns the same events as NDJSON. The route allows 10 questions per hour and 30 per day per visitor, and 300 per day in total; over a limit it answers `429` with `Retry-After`.

### MCP server
`scripts/mcp-server.ts` serves the `search_listings` tool over stdio (needs `DATABASE_URL` and `VOYAGE_API_KEY`, not `ANTHROPIC_API_KEY`: the client brings its own model). Claude Code finds it through [`.mcp.json`](.mcp.json) when started from this folder, and asks before running it. Then ask *"Trouve un T3 à Lyon sans ascenseur"*.

## License
MIT. All listings are fictional.
