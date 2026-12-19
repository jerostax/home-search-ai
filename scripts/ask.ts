// Asks the agent a question from the terminal: Claude calls the hybrid search, then answers.
//   npx tsx scripts/ask.ts "Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €"
// Costs: a few Claude Haiku requests (fractions of a cent) and one Voyage call per search
// (free tier: 3 requests per minute, so wait between runs).
import "./load-env";
import { prisma } from "../src/db/client";
import { runAgent } from "../src/core/agent";
import { describeSearch } from "../src/core/chat-stream";
import { createAgentDeps } from "../src/server/agent-deps";

async function main() {
  const question = process.argv[2];
  if (!question) throw new Error('Usage: npx tsx scripts/ask.ts "your question"');

  // Same events as the web UI: text is printed as it streams, searches as they run.
  const result = await runAgent(createAgentDeps(), question, {
    onEvent: (event) => {
      if (event.type === "turn" && event.turn > 1) process.stdout.write("\n");
      if (event.type === "text") process.stdout.write(event.delta);
      if (event.type === "search") process.stdout.write(`\n[search] ${describeSearch(event.input)}`);
      if (event.type === "search_done") process.stdout.write(` → ${event.outcome}, ${event.count} listings\n`);
    },
  });

  for (const [i, call] of result.toolCalls.entries()) {
    const detail = call.error ?? `ids ${call.resultIds.join(", ") || "none"}`;
    console.log(`\nsearch ${i + 1} (${call.outcome}): ${JSON.stringify(call.input)} → ${detail}`);
  }
  console.log(`\nFinal answer:\n${result.answer}\n`);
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
