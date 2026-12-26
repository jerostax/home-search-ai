import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/db/client";
import type { AgentDeps } from "@/core/agent";
import { createVoyageEmbedder } from "@/core/embeddings";
import { searchListings } from "@/core/search";

/** The hybrid search wired to Voyage and Postgres. Also used alone by the MCP server, which needs no Claude key. */
export function createListingSearch(): AgentDeps["search"] {
  const voyageKey = process.env.VOYAGE_API_KEY;
  if (!voyageKey) throw new Error("VOYAGE_API_KEY is not set");
  const embed = createVoyageEmbedder({ apiKey: voyageKey });
  return (params) => searchListings({ embed, queryRaw: (sql) => prisma.$queryRaw(sql) }, params);
}

/**
 * Real dependencies of the agent loop, shared by the /api/ask route and scripts/ask.ts. Each Claude
 * request is streamed: text deltas reach `onText` as they are generated, and the loop gets the same
 * final message as a non-streamed call. `signal` aborts the in-flight request (the user left).
 */
export function createAgentDeps(options: { signal?: AbortSignal } = {}): AgentDeps {
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY

  return {
    createMessage: (params, onText) => {
      const stream = client.messages.stream(params, { signal: options.signal });
      stream.on("text", onText);
      return stream.finalMessage();
    },
    search: createListingSearch(),
  };
}
