import { z } from "zod";

// One model for listings and questions: vectors from two models are not comparable (ADR 0005).
export const EMBEDDING_MODEL = "voyage-4-lite";
// Must match the `vector(1024)` column.
export const EMBEDDING_DIMENSIONS = 1024;

// Voyage limits per request for voyage-4-lite: 1,000 texts and 1M tokens. We keep a margin on
// tokens because we only estimate them.
export const MAX_TEXTS_PER_REQUEST = 1000;
export const MAX_TOKENS_PER_REQUEST = 900_000;

/** `document` when indexing listings, `query` for a user question: Voyage adds a different prompt. */
export type InputType = "document" | "query";

/**
 * Text that represents a listing in vector space: title and description only. Price, rooms and
 * amenities are exact criteria handled by SQL filters, not by the embedding.
 */
export function toEmbeddingText(listing: { title: string; description: string }): string {
  const title = listing.title.trim();
  const description = listing.description.trim();
  if (!title || !description) throw new Error("A listing needs a title and a description to be embedded");
  return `${title}\n\n${description}`;
}

/**
 * Upper-bound token estimate, without calling the API: ~1 token per 3 characters of French text
 * (real tokenizers average closer to 4). Only used to size batches and show a cost before a run.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

/** Splits texts into consecutive batches that respect both request limits, keeping their order. */
export function toBatches(
  texts: string[],
  limits = { maxTexts: MAX_TEXTS_PER_REQUEST, maxTokens: MAX_TOKENS_PER_REQUEST },
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentTokens = 0;

  for (const text of texts) {
    const tokens = estimateTokens(text);
    if (tokens > limits.maxTokens) throw new Error(`A text of ~${tokens} tokens exceeds the per-request limit`);
    if (current.length === limits.maxTexts || currentTokens + tokens > limits.maxTokens) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(text);
    currentTokens += tokens;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

// Only the fields we use from POST /v1/embeddings. `index` says which input each vector belongs to.
const VoyageResponseSchema = z.object({
  data: z.array(z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number()) })),
  usage: z.object({ total_tokens: z.number().int().nonnegative() }),
});

export type EmbedResult = { embeddings: number[][]; totalTokens: number };
export type EmbedTexts = (texts: string[], inputType: InputType) => Promise<EmbedResult>;

/**
 * Creates the function that calls Voyage. The key and `fetch` are injected so tests run without
 * network or key. Fails loudly on any error: callers are scripts run by hand, not a hot path.
 */
export function createVoyageEmbedder(options: { apiKey: string; fetch?: typeof fetch }): EmbedTexts {
  const doFetch = options.fetch ?? fetch;

  return async (texts, inputType) => {
    if (texts.length === 0) return { embeddings: [], totalTokens: 0 };

    const response = await doFetch("https://api.voyageai.com/v1/embeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
      // truncation: false → an over-long text is an error rather than silently cut.
      body: JSON.stringify({ input: texts, model: EMBEDDING_MODEL, input_type: inputType, truncation: false }),
    });
    if (!response.ok) {
      // The body explains the error (bad model, quota…); it never contains the key.
      throw new Error(`Voyage API error ${response.status}: ${(await response.text()).slice(0, 500)}`);
    }

    const body = VoyageResponseSchema.parse(await response.json());
    if (body.data.length !== texts.length) {
      throw new Error(`Voyage returned ${body.data.length} embeddings for ${texts.length} texts`);
    }
    // Put vectors back in input order, whatever order the API used.
    const embeddings: number[][] = new Array(texts.length);
    for (const item of body.data) {
      if (item.index >= texts.length || embeddings[item.index]) {
        throw new Error(`Voyage returned an unexpected or duplicate index ${item.index}`);
      }
      assertDimensions(item.embedding);
      embeddings[item.index] = item.embedding;
    }
    return { embeddings, totalTokens: body.usage.total_tokens };
  };
}

function assertDimensions(vector: number[]) {
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Expected ${EMBEDDING_DIMENSIONS} dimensions, got ${vector.length}`);
  }
}

/** pgvector's text format, `[0.1,0.2,…]`, to be cast with `::vector` in a parameterised query. */
export function toVectorLiteral(vector: number[]): string {
  assertDimensions(vector);
  if (!vector.every(Number.isFinite)) throw new Error("A vector contains NaN or Infinity");
  return `[${vector.join(",")}]`;
}
