import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { SEARCH_TOOL } from "./agent";
import { createListingsMcpServer, type McpServerDeps } from "./mcp-server";
import type { SearchResult } from "./search";

const LISTING: SearchResult = {
  id: 42,
  title: "T3 lumineux",
  description: "Au calme.",
  city: "Lyon",
  price: 350_000,
  rooms: 3,
  bedrooms: 2,
  squareMeters: 65,
  propertyType: "APARTMENT",
  transactionType: "SALE",
  energyClass: "C",
  hasBalcony: true,
  hasGarden: false,
  hasParking: false,
  hasPool: false,
  hasElevator: false,
  similarity: 0.51234,
};

// A real MCP client talking to the server in memory: the protocol is exercised, not the network.
async function connect(search: McpServerDeps["search"], onError?: McpServerDeps["onError"]) {
  const client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createListingsMcpServer({ search, onError }).connect(serverSide);
  await client.connect(clientSide);
  return client;
}

describe("createListingsMcpServer", () => {
  it("exposes the search as one read-only tool, with the same fields as the agent's tool", async () => {
    const { tools } = await (await connect(async () => [])).listTools();
    expect(tools.map((t) => t.name)).toEqual(["search_listings"]);
    expect(tools[0].annotations?.readOnlyHint).toBe(true);
    expect(tools[0].inputSchema.properties).toEqual(SEARCH_TOOL.input_schema.properties);
    expect(tools[0].inputSchema.required ?? []).toEqual([]);
  });

  it("runs the search and returns the listings in the agent's format", async () => {
    const search = vi.fn(async () => [LISTING]);
    const client = await connect(search);
    const result = await client.callTool({ name: "search_listings", arguments: { city: "Lyon", hasElevator: false } });

    expect(search).toHaveBeenCalledWith({ city: "Lyon", hasElevator: false, limit: 5 });
    const [content] = result.content as { type: string; text: string }[];
    expect(JSON.parse(content.text)).toMatchObject([{ id: 42, amenities: ["hasBalcony"], similarity: 0.512 }]);
  });

  it.each([{ minPrice: -5 }, { minPrice: 500_000, maxPrice: 100_000 }])("rejects %j without searching", async (args) => {
    const search = vi.fn(async () => [LISTING]);
    const result = await (await connect(search)).callTool({ name: "search_listings", arguments: args });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("minPrice");
    expect(search).not.toHaveBeenCalled();
  });

  it("hides the details of a failed search from the client", async () => {
    const error = new Error("password authentication failed");
    const onError = vi.fn();
    const client = await connect(async () => Promise.reject(error), onError);
    const result = await client.callTool({ name: "search_listings", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain("password");
    expect(onError).toHaveBeenCalledWith(error);
  });
});
