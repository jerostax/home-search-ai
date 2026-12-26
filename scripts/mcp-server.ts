// Serves the listing search to an MCP client over stdio. The client starts this process itself
// (see .mcp.json); run it by hand only to debug:
//   npx tsx scripts/mcp-server.ts
// Costs: one Voyage call per search that has a `query` text. No Claude request.
import "./load-env";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { prisma } from "../src/db/client";
import { createListingsMcpServer } from "../src/core/mcp-server";
import { createListingSearch } from "../src/server/agent-deps";

async function main() {
  // stdout carries the protocol messages: anything logged must go to stderr.
  const server = createListingsMcpServer({ search: createListingSearch(), onError: console.error });
  // The client closes stdin when it leaves: release the database connections so the process exits.
  process.stdin.on("end", () => void prisma.$disconnect());
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
