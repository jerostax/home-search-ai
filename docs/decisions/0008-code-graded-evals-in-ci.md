# 0008 — Code-graded evals in CI, with cost and latency

Date: 2026-12-19 · Status: accepted

## Context
The unit tests of the agent use a fake Claude client: they test the loop, not the model's behaviour. A change to the system prompt, a tool description or the model can make Claude misread a negation or a budget, and nothing would notice. The output is not deterministic, so a single pass/fail per question is not enough either. Cost and latency must stay visible because the demo is public under a $10/month cap.

## Decision
- **Cases** (`evals/cases.ts`): 15 real questions covering criteria extraction (negations, budgets, rent vs sale, amenities, surface), fuzzy wishes, no-match situations, off-topic requests and a prompt injection.
- **Graders are code** (`src/core/evals.ts`, unit-tested): they read the agent's trace (`AgentResult`), not its prose. Filters checked on the tool inputs (`searchedWith`, `searchMatches`); every cited listing checked against the user's criteria on its own data (`everyCited`); known answers checked by id (`cites`, verified in SQL on Neon `dev`). Every case also checks: status `answered`, no invented id, no Markdown.
- **Gate**: pass rate ≥ 90% and every `critical` case passes (off-topic refusals, injected citation). One flaky case out of 15 passes; two do not.
- **Metrics per case**: total latency, time to first streamed text, requests, searches, tokens and cost from the token counts and the model's price (`PRICES_PER_MTOK`). The report shows p50/p95 and totals.
- **CI**: a separate `Evals` workflow, on pull requests that touch the agent, its wiring or the cases, and on demand. It reads the Neon `dev` branch (no reseed planned) with its own Anthropic key; the report goes to the job summary. The job fails under the gate but is not a required check.

## Options considered
- **LLM as judge** (a second model grades the answer): useful for tone or helpfulness, but it costs, varies and needs its own evaluation. Everything this project must guarantee (right filters, grounded citations, refusals) is checkable by code.
- **Exact expected answers / snapshots**: break on every harmless rewording.
- **Several runs per case** to measure flakiness: more reliable, but multiplies the cost; the 90% threshold absorbs one flaky case. Revisit if a case flips often.
- **Dedicated Neon branch for CI**: more isolated, one more branch to keep in sync; `dev` is not reseeded.
- **Running on every push**: pays for runs where the agent did not change.

## Consequences
- A full run costs about $0.01 and takes about a minute (first measure: 15/15, p50 2.9 s, p95 8.8 s, first text p50 1.7 s, $0.0007 per question).
- Expected ids are those of the `dev` branch: reseeding it means updating `cites(...)`.
- Switching models (ADR 0006) is now a measured decision: run the evals with the other model and compare pass rate, latency and cost.
