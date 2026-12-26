import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  type AgentDeps,
  type AgentEvent,
  MAX_SEARCHES,
  SEARCH_TOOL,
  SEARCH_TOOL_NAME,
  executeToolCall,
  extractCitedIds,
  removeUnknownCitations,
  runAgent,
  toToolListing,
} from "./agent";
import type { SearchResult } from "./search";

function listing(id: number, overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id,
    title: `Annonce ${id}`,
    description: "Bel appartement lumineux. ".repeat(40),
    city: "Lyon",
    price: 300000,
    rooms: 3,
    bedrooms: 2,
    squareMeters: 70,
    propertyType: "APARTMENT",
    transactionType: "SALE",
    energyClass: "C",
    hasBalcony: true,
    hasGarden: false,
    hasParking: false,
    hasPool: false,
    hasElevator: true,
    similarity: 0.61234,
    ...overrides,
  };
}

function toolUse(id: string, input: unknown, name = SEARCH_TOOL_NAME): Anthropic.ToolUseBlock {
  return { type: "tool_use", id, name, input } as Anthropic.ToolUseBlock;
}

// Only the fields the loop reads; the cast keeps the fake short.
function message(
  stop_reason: Anthropic.Message["stop_reason"],
  content: Array<Anthropic.ToolUseBlock | { type: "text"; text: string }>,
): Anthropic.Message {
  return { content, stop_reason, usage: { input_tokens: 100, output_tokens: 20 } } as unknown as Anthropic.Message;
}

const text = (t: string) => ({ type: "text" as const, text: t });

/** A fake client that replays the given responses in order and records every request. */
function fakeDeps(responses: Anthropic.Message[], search: AgentDeps["search"] = async () => [listing(1)]) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const deps: AgentDeps = {
    createMessage: async (params, onText) => {
      // Snapshot: the loop keeps pushing to the same messages array.
      requests.push({ ...params, messages: [...params.messages] });
      const next = responses.shift();
      if (!next) throw new Error("No more fake responses");
      // Like the real stream: each text block reaches onText (in one delta here) before the message resolves.
      for (const block of next.content) if (block.type === "text") onText(block.text);
      return next;
    },
    search: vi.fn(search),
  };
  return { deps, requests };
}

describe("SEARCH_TOOL", () => {
  it("exposes the Zod schema as an object JSON Schema, without $schema", () => {
    expect(SEARCH_TOOL.input_schema.type).toBe("object");
    expect(SEARCH_TOOL.input_schema).not.toHaveProperty("$schema");
    expect(Object.keys(SEARCH_TOOL.input_schema.properties as object)).toEqual(
      expect.arrayContaining(["query", "city", "maxPrice", "hasElevator", "limit"]),
    );
  });

  it("tells the model that negations go to filters", () => {
    expect(SEARCH_TOOL.description).toContain("hasElevator: false");
  });
});

describe("extractCitedIds", () => {
  it("returns [#id] citations in order, without duplicates", () => {
    expect(extractCitedIds("Voici [#12] et [#3], et encore [#12]. Pas #7 ni [7].")).toEqual([12, 3]);
  });
});

describe("removeUnknownCitations", () => {
  it("keeps returned ids and drops the others with their leading space", () => {
    expect(removeUnknownCitations("Voyez [#1] et [#99].", new Set([1]))).toBe("Voyez [#1] et.");
    expect(removeUnknownCitations("[#99] seul", new Set())).toBe("seul");
  });
});

describe("toToolListing", () => {
  it("shortens the description, lists amenities and rounds the similarity", () => {
    const l = toToolListing(listing(1));
    expect(l.description.length).toBe(400);
    expect(l.amenities).toEqual(["hasBalcony", "hasElevator"]);
    expect(l.similarity).toBe(0.612);
  });
});

describe("executeToolCall", () => {
  it("returns the listings as JSON when the input is valid", async () => {
    const { deps } = fakeDeps([]);
    const execution = await executeToolCall(deps, toolUse("t1", { city: "Lyon", hasElevator: false }));
    expect(deps.search).toHaveBeenCalledWith({ city: "Lyon", hasElevator: false });
    expect(execution.result.is_error).toBeUndefined();
    expect(JSON.parse(execution.result.content as string)[0].id).toBe(1);
    expect(execution.log).toMatchObject({ outcome: "ok", resultIds: [1] });
  });

  it("sends Zod errors back to the model without searching", async () => {
    const { deps } = fakeDeps([]);
    const execution = await executeToolCall(deps, toolUse("t1", { maxPrice: -5, minRooms: "trois" }));
    expect(deps.search).not.toHaveBeenCalled();
    expect(execution.result.is_error).toBe(true);
    expect(execution.result.content).toContain("maxPrice");
    expect(execution.log.outcome).toBe("invalid");
  });

  it("reports an unknown tool as an error", async () => {
    const { deps } = fakeDeps([]);
    const execution = await executeToolCall(deps, toolUse("t1", {}, "delete_listings"));
    expect(execution.result.is_error).toBe(true);
    expect(execution.log.outcome).toBe("unknown_tool");
  });

  it("hides the search error details from the model", async () => {
    const { deps } = fakeDeps([], async () => {
      throw new Error("connection string postgres://secret");
    });
    const execution = await executeToolCall(deps, toolUse("t1", { city: "Lyon" }));
    expect(execution.result.is_error).toBe(true);
    expect(execution.result.content).not.toContain("secret");
    expect(execution.log.outcome).toBe("failed");
  });
});

describe("runAgent", () => {
  it("runs the search Claude asks for, sends the result back, and returns the cited listings", async () => {
    const { deps, requests } = fakeDeps([
      message("tool_use", [text("Je cherche."), toolUse("t1", { city: "Lyon", query: "lumineux" })]),
      message("end_turn", [text("Je vous propose [#1].")]),
    ]);

    const result = await runAgent(deps, "Un appart lumineux à Lyon");

    expect(result.status).toBe("answered");
    expect(result.answer).toBe("Je vous propose [#1].");
    expect(result.listings.map((l) => l.id)).toEqual([1]);
    expect(result.unknownIds).toEqual([]);
    expect(result.turns).toBe(2);
    expect(result.usage).toEqual({ inputTokens: 200, outputTokens: 40 });
    // Second request: question, assistant turn with the tool_use, user turn with the matching tool_result.
    const [, assistantTurn, toolTurn] = requests[1].messages;
    expect(assistantTurn.role).toBe("assistant");
    expect(toolTurn).toMatchObject({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] });
  });

  it("answers all tool calls of one turn in a single user message", async () => {
    const { deps, requests } = fakeDeps([
      message("tool_use", [toolUse("t1", { city: "Lyon" }), toolUse("t2", { city: "Paris" })]),
      message("end_turn", [text("Rien de mieux que [#1].")]),
    ]);
    await runAgent(deps, "Lyon ou Paris ?");
    const toolTurn = requests[1].messages[2];
    expect((toolTurn.content as Anthropic.ToolResultBlockParam[]).map((b) => b.tool_use_id)).toEqual(["t1", "t2"]);
  });

  it("lets Claude fix an invalid call after an is_error result", async () => {
    const { deps } = fakeDeps([
      message("tool_use", [toolUse("t1", { minPrice: 500000, maxPrice: 100000 })]),
      message("tool_use", [toolUse("t2", { maxPrice: 500000 })]),
      message("end_turn", [text("Voici [#1].")]),
    ]);
    const result = await runAgent(deps, "moins de 500 000 €");
    expect(result.toolCalls.map((c) => c.outcome)).toEqual(["invalid", "ok"]);
    expect(result.status).toBe("answered");
  });

  it("asks once for a correction when the answer cites an id no search returned", async () => {
    const { deps, requests } = fakeDeps([
      message("tool_use", [toolUse("t1", { city: "Lyon" })]),
      message("end_turn", [text("Je recommande [#1] et [#99].")]),
      message("end_turn", [text("Je recommande [#1].")]),
    ]);
    const result = await runAgent(deps, "Lyon");
    expect(requests[2].messages.at(-1)).toMatchObject({ role: "user" });
    expect(requests[2].messages.at(-1)?.content).toContain("[#99]");
    expect(result.answer).toBe("Je recommande [#1].");
    expect(result.unknownIds).toEqual([]);
  });

  it("reports unknown ids when the correction does not fix them", async () => {
    const { deps } = fakeDeps([
      message("end_turn", [text("Je recommande [#99].")]),
      message("end_turn", [text("Toujours [#99].")]),
    ]);
    const result = await runAgent(deps, "Lyon");
    expect(result.status).toBe("answered");
    expect(result.unknownIds).toEqual([99]);
    expect(result.listings).toEqual([]);
  });

  it("stops after maxTurns requests", async () => {
    const { deps, requests } = fakeDeps([
      message("tool_use", [toolUse("t1", { city: "Lyon" })]),
      message("tool_use", [toolUse("t2", { city: "Lyon" })]),
      message("tool_use", [toolUse("t3", { city: "Lyon" })]),
    ]);
    const result = await runAgent(deps, "Lyon", { maxTurns: 2 });
    expect(result.status).toBe("max_turns");
    expect(requests).toHaveLength(2);
  });

  it("stops searching after MAX_SEARCHES calls but still answers every tool call", async () => {
    const calls = Array.from({ length: MAX_SEARCHES + 2 }, (_, i) => toolUse(`t${i}`, { city: "Lyon" }));
    const { deps, requests } = fakeDeps([message("tool_use", calls), message("end_turn", [text("Voici [#1].")])]);
    const result = await runAgent(deps, "Lyon");
    expect(result.status).toBe("answered");
    expect(deps.search).toHaveBeenCalledTimes(MAX_SEARCHES);
    expect(result.toolCalls.filter((c) => c.outcome === "over_limit")).toHaveLength(2);
    expect(requests[1].messages.at(-1)?.content).toHaveLength(MAX_SEARCHES + 2);
  });

  it("never runs the tools of a truncated response", async () => {
    const { deps } = fakeDeps([message("max_tokens", [toolUse("t1", { city: "Ly" })])]);
    const result = await runAgent(deps, "Lyon");
    expect(result.status).toBe("truncated");
    expect(deps.search).not.toHaveBeenCalled();
  });

  it("reports turns, streamed text and searches as events, in order", async () => {
    const { deps } = fakeDeps([
      message("tool_use", [text("Je cherche."), toolUse("t1", { city: "Lyon" }), toolUse("t2", { minPrice: -5 })]),
      message("end_turn", [text("Voici [#1].")]),
    ]);
    const events: AgentEvent[] = [];
    await runAgent(deps, "Lyon", { onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { type: "turn", turn: 1 },
      { type: "text", delta: "Je cherche." },
      { type: "search", input: { city: "Lyon" } },
      { type: "search_done", outcome: "ok", count: 1 },
      { type: "search", input: { minPrice: -5 } },
      { type: "search_done", outcome: "invalid", count: 0 },
      { type: "turn", turn: 2 },
      { type: "text", delta: "Voici [#1]." },
    ]);
  });

  it("starts a new turn for the guardrail correction, so the UI replaces the rejected answer", async () => {
    const { deps } = fakeDeps([
      message("tool_use", [toolUse("t1", { city: "Lyon" })]),
      message("end_turn", [text("Voyez [#99].")]),
      message("end_turn", [text("Voyez [#1].")]),
    ]);
    const events: AgentEvent[] = [];
    await runAgent(deps, "Lyon", { onEvent: (e) => events.push(e) });
    expect(events.filter((e) => e.type === "turn" || e.type === "text").slice(-2)).toEqual([
      { type: "turn", turn: 3 },
      { type: "text", delta: "Voyez [#1]." },
    ]);
  });

  it("stops on a refusal", async () => {
    const { deps } = fakeDeps([message("refusal", [])]);
    const result = await runAgent(deps, "…");
    expect(result.status).toBe("refused");
  });
});
