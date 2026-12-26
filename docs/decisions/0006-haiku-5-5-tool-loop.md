# 0006 — Claude Haiku 5.5 and a hand-written tool-use loop

Date: 2026-12-19 · Status: accepted

## Context
Step 3 lets Claude turn a free-text question ("un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €") into calls to the hybrid search, then answer from the results. The task is mostly extraction (criteria → filters) plus a short grounded answer. The Anthropic workspace has a $10/month cap and the demo will be public.

## Decision
- Model: `claude-haiku-5-5` ($0.10 / $0.50 per million input / output tokens), default effort, adaptive thinking (on by default).
- Loop written by hand in `src/core/agent.ts` (not the SDK's beta tool runner): at most 5 requests per question, tool inputs validated with the same Zod schema as the search, errors returned to the model as `is_error` results.
- Guardrail: the answer cites listings as `[#id]`; an id that no search returned triggers one correction request, then is reported in `unknownIds`.

**Update 2026-12-26 (security review)**: `max_tokens` goes from 16,000 to 4,000 per request and a question runs at most 6 searches, so a question written to be expensive cannot drain the monthly budget.

## Options considered
- **Claude Sonnet 5.5 / Opus 5.5**: 20x / 40x the price per token. Reconsidered if the evals (step 5) show Haiku misreads criteria (negations, budgets, rent vs sale).
- **Tool runner** (`client.beta.messages.toolRunner`): less code, but beta, and the point of this step is to own and explain each turn of the loop.
- **`strict: true` on the tool**: grammar-constrained inputs, but every optional filter would have to become required-and-nullable; Zod validation plus `is_error` gives the model the same feedback without reshaping the schema.

## Consequences
- A question costs a fraction of a cent in tokens; the real limit is Voyage's free tier (each search embeds its query: 3 requests/min, warning 7).
- Forced `tool_choice` is not used; the system prompt tells the model to search before answering.
- The client is injected (`AgentDeps.createMessage`), so the loop is tested without network calls.
