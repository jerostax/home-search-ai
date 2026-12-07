// Generates the text of the fictional listings with Claude Haiku and writes data/listings.json.
// Run once; the JSON is committed and the seed only reads it, so the API is not called again.
//   npx tsx scripts/generate-listings.ts --dry-run   # counts input tokens, generates nothing
//   npx tsx scripts/generate-listings.ts             # generates (resumes if the file exists)
import "./load-env";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { buildBriefs, type ListingBrief } from "../src/seed/briefs";
import { ListingSeedSchema, ListingTextBatchSchema, mergeListing, type ListingSeed } from "../src/seed/listing-seed";

const MODEL = "claude-haiku-5-5";
const COUNT = 300;
const SEED = 42;
const BATCH_SIZE = 20;
const OUTPUT = "data/listings.json";

const SYSTEM = `You write the text of fictional French real-estate listings for a demo search engine.
For each brief, write in French:
- title: a short listing title (max 90 characters), as on a French property website.
- description: 80 to 150 words. Convey every highlight of the brief naturally. Mention the
  surroundings, light, noise, condition or transport when it fits. You may add plausible details
  that are not in the brief (cellar, fireplace, view, floor), but never contradict a fact:
  no garden, balcony, pool, parking or elevator unless the brief says true. Vary tone, structure
  and vocabulary from one listing to the next; avoid stock openings like "Découvrez".
- address: a plausible but fictional street address in the brief's city (number and street, no
  postal code or city).
Return one item per brief, with the brief's briefId.`;

function describeBrief(b: ListingBrief): string {
  const amenities = (["hasBalcony", "hasGarden", "hasParking", "hasPool", "hasElevator"] as const)
    .map((key) => `${key}=${b[key]}`)
    .join(", ");
  const price = b.transactionType === "SALE" ? `${b.price} € (sale)` : `${b.price} €/month (rent)`;
  return `briefId ${b.briefId}: ${b.propertyType} in ${b.city} (${b.postalCode}), ${b.rooms} rooms, ${b.bedrooms} bedrooms, ${b.bathrooms} bathrooms, ${b.squareMeters} m², ${price}, energy class ${b.energyClass}, ${amenities}. Highlights: ${b.highlights.join(", ")}.`;
}

function request(batch: ListingBrief[]) {
  return {
    model: MODEL,
    system: SYSTEM,
    messages: [{ role: "user" as const, content: batch.map(describeBrief).join("\n") }],
    // Low effort: writing short descriptions needs little thinking, and thinking is billed as output.
    output_config: { effort: "low" as const, format: zodOutputFormat(ListingTextBatchSchema) },
  };
}

function loadExisting(): ListingSeed[] {
  if (!existsSync(OUTPUT)) return [];
  return ListingSeedSchema.array().parse(JSON.parse(readFileSync(OUTPUT, "utf8")));
}

async function main() {
  const client = new Anthropic();
  const briefs = buildBriefs(COUNT, SEED);
  const batches = Array.from({ length: Math.ceil(COUNT / BATCH_SIZE) }, (_, i) =>
    briefs.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE),
  );

  if (process.argv.includes("--dry-run")) {
    const { input_tokens } = await client.messages.countTokens(request(batches[0]));
    console.log(`${batches.length} batches of ${BATCH_SIZE}; first batch input: ${input_tokens} tokens`);
    return;
  }

  const listings = loadExisting();
  const done = new Set(listings.map((l) => l.briefId));
  let inputTokens = 0;
  let outputTokens = 0;

  for (const [index, batch] of batches.entries()) {
    const todo = batch.filter((b) => !done.has(b.briefId));
    if (todo.length === 0) continue;

    const response = await client.messages.parse({ ...request(todo), max_tokens: 16000 });
    inputTokens += response.usage.input_tokens;
    outputTokens += response.usage.output_tokens;

    if (response.stop_reason !== "end_turn" || !response.parsed_output) {
      throw new Error(`Batch ${index + 1}: stop_reason ${response.stop_reason}, no parsed output`);
    }
    const texts = new Map(response.parsed_output.listings.map((t) => [t.briefId, t]));
    for (const brief of todo) {
      const text = texts.get(brief.briefId);
      if (!text) throw new Error(`Batch ${index + 1}: no text for brief ${brief.briefId}`);
      listings.push(mergeListing(brief, text));
    }

    // Save after each batch, so a failure does not lose (or re-bill) the batches already done.
    listings.sort((a, b) => a.briefId - b.briefId);
    mkdirSync("data", { recursive: true });
    writeFileSync(OUTPUT, `${JSON.stringify(listings, null, 2)}\n`);
    console.log(`Batch ${index + 1}/${batches.length}: ${listings.length}/${COUNT} listings`);
  }

  console.log(`Usage this run: ${inputTokens} input tokens, ${outputTokens} output tokens`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
