import { createHash } from "node:crypto";
import { prisma } from "@/db/client";
import type { RateLimitStore } from "@/core/rate-limit";

// One statement per increment: Postgres serialises concurrent upserts on the same row, so two
// simultaneous questions cannot both read the old count.
export const postgresRateLimitStore: RateLimitStore = {
  async increment(key, windowStart) {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO rate_limits (key, window_start, count) VALUES (${key}, ${windowStart}, 1)
      ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1
      RETURNING count`;
    return rows[0].count;
  },
  async deleteBefore(date) {
    await prisma.$executeRaw`DELETE FROM rate_limits WHERE window_start < ${date}`;
  },
};

/**
 * Pseudonymous visitor id: a SHA-256 of the client IP, so the table never holds an IP in clear.
 * Vercel overwrites x-forwarded-for with the real client IP (no spoofing); locally it may be absent.
 */
export function visitorIdFrom(request: Request): string {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return createHash("sha256").update(ip).digest("hex");
}
