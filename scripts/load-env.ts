import { existsSync } from "node:fs";

// Side-effect module: import it first in CLI scripts (and prisma.config.ts), which do not get
// Next's env loading. Same order as Next: the first file loaded wins, so .env.development.local
// (Neon `dev` branch) overrides .env.local (pulled from Vercel, whose Development values point to
// the production branch). Neither file exists in CI.
for (const file of [".env.development.local", ".env.local"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}
