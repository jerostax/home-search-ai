# 0005 — Switch embeddings to Voyage `voyage-4-lite`

Date: 2026-12-18 · Status: accepted · Supersedes [0003](0003-voyage-embeddings.md) (model choice only)

## Context
ADR 0003 picked `voyage-3.5-lite`. By December 2026, Voyage lists it among "older models", which get no free tokens; the 200M free tokens now apply to the voyage-4 series. The account has no payment method. No listing has been embedded yet, so switching costs nothing.

## Decision
`voyage-4-lite`, default output dimension (1024), `input_type` `document` for listings and `query` for user questions, as in 0003.

## Options considered
- **Stay on `voyage-3.5-lite`**: same price per token ($0.02/M), but billed from the first token once a card is added, and an older model.
- **`voyage-4` / `voyage-4-large`**: better quality at 3x / 6x the price. The voyage-4 series shares one embedding space, so listings could later be indexed with a larger model while queries keep using `voyage-4-lite`. Reconsidered if evals show retrieval misses relevant listings.

## Consequences
- The `vector(1024)` column and the HNSW index stay as they are: no migration.
- Indexing 300 listings is about 50,000–70,000 tokens: one request (limits: 1,000 texts and 1M tokens per request).
- Vectors from 3.5-lite and 4-lite are not comparable: every listing is embedded with the same model, recorded next to the code that calls it.
