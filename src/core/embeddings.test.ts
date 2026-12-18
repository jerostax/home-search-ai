import { describe, expect, it, vi } from "vitest";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  createVoyageEmbedder,
  estimateTokens,
  toBatches,
  toEmbeddingText,
  toVectorLiteral,
} from "./embeddings";

const vector = (value: number) => Array.from({ length: EMBEDDING_DIMENSIONS }, () => value);

describe("toEmbeddingText", () => {
  it("joins the trimmed title and description", () => {
    expect(toEmbeddingText({ title: " T3 lumineux ", description: "Proche du métro.\n" })).toBe(
      "T3 lumineux\n\nProche du métro.",
    );
  });

  it("rejects an empty description", () => {
    expect(() => toEmbeddingText({ title: "T3", description: "   " })).toThrow(/description/);
  });
});

describe("toBatches", () => {
  const limits = { maxTexts: 2, maxTokens: 10 };

  it("returns no batch for no text", () => {
    expect(toBatches([], limits)).toEqual([]);
  });

  it("splits on the text limit and keeps the order", () => {
    expect(toBatches(["a", "b", "c"], limits)).toEqual([["a", "b"], ["c"]]);
  });

  it("splits on the token limit", () => {
    const text = "x".repeat(18); // 6 tokens: two of them exceed 10
    expect(toBatches([text, text], limits)).toEqual([[text], [text]]);
  });

  it("accepts a batch exactly at the token limit", () => {
    const text = "x".repeat(15); // 5 tokens
    expect(toBatches([text, text], limits)).toEqual([[text, text]]);
  });

  it("rejects a single text above the token limit", () => {
    expect(() => toBatches(["x".repeat(33)], limits)).toThrow(/exceeds/);
  });
});

describe("estimateTokens", () => {
  it("rounds up", () => {
    expect(estimateTokens("abcd")).toBe(2);
  });
});

describe("createVoyageEmbedder", () => {
  function fakeFetch(status: number, body: unknown) {
    return vi.fn(async () => new Response(JSON.stringify(body), { status }));
  }

  it("sends the model and input type, and returns vectors in input order", async () => {
    const fetch = fakeFetch(200, {
      data: [
        { index: 1, embedding: vector(0.2) },
        { index: 0, embedding: vector(0.1) },
      ],
      usage: { total_tokens: 12 },
    });
    const embed = createVoyageEmbedder({ apiKey: "test-key", fetch });

    const result = await embed(["premier", "second"], "document");

    expect(result.embeddings.map((v) => v[0])).toEqual([0.1, 0.2]);
    expect(result.totalTokens).toBe(12);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      input: ["premier", "second"],
      model: EMBEDDING_MODEL,
      input_type: "document",
    });
  });

  it("does not call the API for no text", async () => {
    const fetch = fakeFetch(200, {});
    await expect(createVoyageEmbedder({ apiKey: "k", fetch })([], "query")).resolves.toEqual({
      embeddings: [],
      totalTokens: 0,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects a vector of the wrong dimension", async () => {
    const fetch = fakeFetch(200, { data: [{ index: 0, embedding: [0.1, 0.2] }], usage: { total_tokens: 1 } });
    await expect(createVoyageEmbedder({ apiKey: "k", fetch })(["a"], "query")).rejects.toThrow(/dimensions/);
  });

  it("rejects a missing vector", async () => {
    const fetch = fakeFetch(200, { data: [{ index: 0, embedding: vector(0) }], usage: { total_tokens: 1 } });
    await expect(createVoyageEmbedder({ apiKey: "k", fetch })(["a", "b"], "query")).rejects.toThrow(/1 embeddings for 2/);
  });

  it("reports an HTTP error with the API message and without the key", async () => {
    const fetch = fakeFetch(429, { detail: "Rate limit exceeded" });
    const error = await createVoyageEmbedder({ apiKey: "secret-key", fetch })(["a"], "query").catch((e) => e);
    expect(error.message).toMatch(/429.*Rate limit/);
    expect(error.message).not.toContain("secret-key");
  });
});

describe("toVectorLiteral", () => {
  it("formats a vector for pgvector", () => {
    expect(toVectorLiteral([1, 2.5, ...vector(0).slice(2)])).toMatch(/^\[1,2\.5,0,/);
  });

  it("rejects NaN", () => {
    expect(() => toVectorLiteral([Number.NaN, ...vector(0).slice(1)])).toThrow(/NaN/);
  });

  it("rejects the wrong dimension", () => {
    expect(() => toVectorLiteral([1, 2])).toThrow(/dimensions/);
  });
});
