# 0004 — Prisma 7 with raw SQL for vectors

Date: 2026-12-07 · Status: accepted

## Context
Listings live in Neon Postgres with a pgvector `vector(1024)` column. The project needs typed queries and versioned migrations. In December 2026, Prisma 7.10 is the stable line; Prisma 8 is a release candidate (published almost daily) and adds native pgvector support through `@prisma/orm-extension-pgvector`, with a new contract-based authoring model.

## Decision
Prisma 7.10 (`prisma-client` generator, `@prisma/adapter-pg`). The embedding column is declared `Unsupported("vector(1024)")`; writes and similarity queries go through `$executeRaw` / `$queryRaw` tagged templates (parameterised, no string concatenation), wrapped in a few small functions. Migrations run on the direct (unpooled) URL; the app uses the pooled URL.

## Options considered
- **Prisma 8 RC**: typed `cosineDistance` and automatic extension migration, but not stable yet and thinly documented. Reconsider once 8.0 is released.
- **Drizzle**: native `vector` column type and SQL-like query builder, but Prisma is more common in Next.js codebases and already planned.
- **Raw `pg` only**: no generated types or migrations to maintain by hand.

## Consequences
- The `embedding` field is absent from the generated client: `findMany` never returns it and `create` cannot set it. Raw query results must be typed (and validated) by hand.
- The pgvector extension and the HNSW index are added to the SQL migration by hand (`migrate dev --create-only`, then edit).
- Moving to Prisma 8 later means migrating the schema to its contract format.
