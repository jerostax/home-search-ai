# 0010 — Local MCP server exposing the listing search

Date: 2026-12-26 · Status: accepted

## Context
The AI core has no dependency on Next (ADR 0002). MCP (Model Context Protocol) is the standard way to offer a tool to any AI client, such as Claude Code or Claude Desktop: a second consumer of the core, outside the web app.

## Decision
- **One read-only tool, `search_listings`** (`src/core/mcp-server.ts`), with the same name, description, Zod schema and result format as the tool of our own agent loop. One definition, two consumers.
- **Expose the search, not the agent.** The client already has a model and runs its own tool loop; wrapping `runAgent` would pay for a second model to rephrase the first one's question.
- **stdio transport, local only** (`scripts/mcp-server.ts`): the client starts the process, credentials stay in the local env files, nothing new is public. `.mcp.json` declares it for Claude Code.
- **Official SDK v1** (`@modelcontextprotocol/sdk`), a dev dependency: the deployed app does not use it.

## Options considered
- **Remote server over HTTP** on Vercel: usable without cloning the repository, but a second public endpoint that calls Voyage, so it needs its own rate limit and probably authentication.
- **An `ask` tool wrapping the whole agent**: keeps our citation guardrail, but costs a Claude request per call and hides the listings' data from the client's model.

## Consequences
- The citation guardrail does not apply: the client's model writes the answer, and we do not see it.
- Trying it requires a clone, a database with the listings, and a Voyage key.
