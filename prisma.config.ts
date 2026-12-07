import { defineConfig } from "prisma/config";
// Prisma 7 no longer loads env files: this reads .env.development.local, then .env.local.
// Absent in CI, where `prisma generate` needs no database URL.
import "./scripts/load-env";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Direct (unpooled) connection: the CLI runs migrations, which need a session
    // that Neon's PgBouncer pooler in transaction mode does not guarantee.
    url: process.env.DATABASE_URL_UNPOOLED,
  },
});
