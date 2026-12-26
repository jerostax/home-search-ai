import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type AgentDeps, SEARCH_TOOL, SEARCH_TOOL_NAME, toToolListing } from "./agent";
import { SearchParamsSchema } from "./search";

export type McpServerDeps = {
  search: AgentDeps["search"];
  /** Receives the real error of a failed search; the client only gets a generic message. */
  onError?: (error: unknown) => void;
};

/**
 * MCP server exposing the hybrid search as one read-only tool: same name, description, schema and
 * result format as the tool of our own agent loop. Here the client (Claude Code, Claude Desktop…)
 * runs the loop with its own model, so the citation guardrail of `runAgent` does not apply.
 */
export function createListingsMcpServer(deps: McpServerDeps): McpServer {
  const server = new McpServer({ name: "home-search-ai", version: "0.1.0" });

  server.registerTool(
    SEARCH_TOOL_NAME,
    {
      title: "Search listings",
      description: `${SEARCH_TOOL.description} The listings are fictional demo data.`,
      // The SDK validates the input with this schema and returns Zod's message as an isError result.
      inputSchema: SearchParamsSchema,
      annotations: { readOnlyHint: true },
    },
    async (params) => {
      try {
        const listings = await deps.search(params);
        return { content: [{ type: "text", text: JSON.stringify(listings.map(toToolListing)) }] };
      } catch (error) {
        deps.onError?.(error);
        return { content: [{ type: "text", text: "The search failed. Try again once." }], isError: true };
      }
    },
  );

  return server;
}
