// Asks the agent a question from the terminal: Claude calls the hybrid search, then answers.
//   npx tsx scripts/ask.ts "Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €"
// Costs: a few Claude Haiku requests (fractions of a cent) and one Voyage call per search
// (free tier: 3 requests per minute, so wait between runs).
import "./load-env";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../src/db/client";
import { runAgent } from "../src/core/agent";
import { createVoyageEmbedder } from "../src/core/embeddings";
import { searchListings } from "../src/core/search";

async function main() {
  const question = process.argv[2];
  if (!question) throw new Error('Usage: npx tsx scripts/ask.ts "your question"');
  const voyageKey = process.env.VOYAGE_API_KEY;
  if (!voyageKey) throw new Error("VOYAGE_API_KEY is not set");

  const client = new Anthropic(); // reads ANTHROPIC_API_KEY
  const embed = createVoyageEmbedder({ apiKey: voyageKey });
  const result = await runAgent(
    {
      createMessage: (params) => client.messages.create(params),
      search: (params) => searchListings({ embed, queryRaw: (sql) => prisma.$queryRaw(sql) }, params),
    },
    question,
  );

  for (const [i, call] of result.toolCalls.entries()) {
    const detail = call.error ?? `ids ${call.resultIds.join(", ") || "none"}`;
    console.log(`search ${i + 1} (${call.outcome}): ${JSON.stringify(call.input)} → ${detail}`);
  }
  console.log(`\n${result.answer}\n`);
  console.log(
    `status ${result.status} · ${result.turns} requests · ${result.usage.inputTokens} input / ` +
      `${result.usage.outputTokens} output tokens · cited ${result.listings.map((l) => l.id).join(", ") || "none"}` +
      (result.unknownIds.length > 0 ? ` · UNKNOWN ids ${result.unknownIds.join(", ")}` : ""),
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
