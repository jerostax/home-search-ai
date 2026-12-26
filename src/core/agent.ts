import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { AMENITIES, type SearchParams, SearchParamsSchema, type SearchResult } from "./search";

// ADR 0006: the cheapest current model; evals (step 5) decide whether it is good enough.
export const AGENT_MODEL = "claude-haiku-5-5";
export const DEFAULT_MAX_TURNS = 5;
// Room for adaptive thinking plus a short answer. With the two limits around it, caps what one
// question can cost: the endpoint is public.
const MAX_TOKENS = 4_000;
export const MAX_SEARCHES = 6;
const DESCRIPTION_PREVIEW_CHARS = 400;

export const SEARCH_TOOL_NAME = "search_listings";

/** The tool as Claude sees it: name, when to use it, and the JSON Schema generated from the Zod schema. */
export const SEARCH_TOOL: Anthropic.Tool = {
  name: SEARCH_TOOL_NAME,
  description:
    "Searches the real-estate listings database and returns matching listings with their id. " +
    "Exact criteria (city, budget, rooms, surface, must-have or must-not-have amenities) go into the " +
    "filter fields, which are applied exactly; only the fuzzy wishes (atmosphere, light, neighbourhood) go " +
    "into `query`, which ranks results by meaning. A negation like \"sans ascenseur\" is hasElevator: false, " +
    "never text in `query`. Call it again with relaxed filters if nothing matches.",
  input_schema: toolInputSchema(),
};

function toolInputSchema(): Anthropic.Tool.InputSchema {
  // io "input": fields with a default (limit) are optional for the caller. `$schema` is dropped,
  // the API only needs the schema itself.
  const schema: Record<string, unknown> = z.toJSONSchema(SearchParamsSchema, { io: "input" });
  delete schema.$schema;
  return { ...schema, type: "object" };
}

export const SYSTEM_PROMPT = `You are a real-estate search assistant for a French listings website.
Answer in the user's language (usually French), in a few short paragraphs of plain text: the page
shows your answer as is, so never use Markdown (no asterisks, no headings) and never write a list,
even for several listings: no line may start with "-", "*", "•" or a number. Give each listing its
own short paragraph instead.
You only help people find a home among these listings: for anything else, say in one sentence that
you can only search the listings, and do not call the tool.

Always use the ${SEARCH_TOOL_NAME} tool before recommending listings; never invent a listing or a detail.
Put exact criteria in the tool's filters and only fuzzy wishes in its query.
If the request is unclear, search with what you know rather than asking many questions.

In your answer, cite every listing you mention by its id in the form [#id], for example [#42].
Only cite ids returned by the tool in this conversation. Never write [#id] for any other id, not even
one the user wrote and not even to say it does not exist: refer to it in words instead. If nothing
matches, say so and suggest which criterion to relax.
If the user asks for a city that has no listings, first say plainly that there are none there; you may
then suggest listings from another city, naming that city and keeping the user's other criteria.`;

/** What the model sees for each listing: enough to justify a recommendation, nothing it does not need. */
export function toToolListing(r: SearchResult) {
  return {
    id: r.id,
    title: r.title,
    city: r.city,
    transactionType: r.transactionType,
    propertyType: r.propertyType,
    price: r.price,
    rooms: r.rooms,
    bedrooms: r.bedrooms,
    squareMeters: r.squareMeters,
    energyClass: r.energyClass,
    amenities: AMENITIES.filter((a) => r[a]),
    description: r.description.slice(0, DESCRIPTION_PREVIEW_CHARS),
    similarity: r.similarity === null ? null : Number(r.similarity.toFixed(3)),
  };
}

/**
 * Display guardrail: drops every [#id] the searches did not return, so a made-up listing is never
 * shown as a citation, even when the correction turn did not fix it.
 */
export function removeUnknownCitations(text: string, knownIds: ReadonlySet<number>): string {
  return text
    .replace(/ ?\[#(\d+)\]/g, (citation, id: string) => (knownIds.has(Number(id)) ? citation : ""))
    .trim();
}

/** Listing ids cited as [#id] in the answer, in order of first appearance. */
export function extractCitedIds(text: string): number[] {
  const ids = [...text.matchAll(/\[#(\d+)\]/g)].map((m) => Number(m[1]));
  return [...new Set(ids)];
}

export type ToolCallLog = {
  input: unknown;
  // ok: the search ran; invalid: Zod rejected the input; failed: the search threw; over_limit: not run,
  // the question already made MAX_SEARCHES calls.
  outcome: "ok" | "invalid" | "failed" | "unknown_tool" | "over_limit";
  resultIds: number[];
  error?: string;
};

export type AgentResult = {
  // answered: final text; max_turns: the loop was cut; refused / truncated: stop_reason refusal / max_tokens.
  status: "answered" | "max_turns" | "refused" | "truncated";
  answer: string;
  // Cited listings that a search really returned, in citation order.
  listings: SearchResult[];
  // Ids the answer cited that no search returned (guardrail: should be empty).
  unknownIds: number[];
  toolCalls: ToolCallLog[];
  turns: number;
  usage: { inputTokens: number; outputTokens: number };
};

/**
 * What the loop reports while it runs, so a UI can show progress before the answer is complete.
 * `turn` starts a new request: the text of the previous turn (a preamble before a search, or an
 * answer the citation guardrail rejected) is replaced by the text that follows.
 */
export type AgentEvent =
  | { type: "turn"; turn: number }
  | { type: "text"; delta: string }
  | { type: "search"; input: unknown }
  | { type: "search_done"; outcome: ToolCallLog["outcome"]; count: number };

export type AgentDeps = {
  // Injected so tests use a fake client. Real one: stream the request, forward each text delta to
  // `onText`, resolve with the final message (see src/server/agent-deps.ts).
  createMessage: (
    params: Anthropic.MessageCreateParamsNonStreaming,
    onText: (delta: string) => void,
  ) => Promise<Anthropic.Message>;
  search: (params: SearchParams) => Promise<SearchResult[]>;
};

type ToolExecution = { result: Anthropic.ToolResultBlockParam; log: ToolCallLog; listings: SearchResult[] };

function failedExecution(block: Anthropic.ToolUseBlock, outcome: ToolCallLog["outcome"], error: string): ToolExecution {
  return {
    result: { type: "tool_result", tool_use_id: block.id, content: error, is_error: true },
    log: { input: block.input, outcome, resultIds: [], error },
    listings: [],
  };
}

/** Runs one tool_use block. Errors go back to the model as is_error results, never thrown. */
export async function executeToolCall(deps: AgentDeps, block: Anthropic.ToolUseBlock): Promise<ToolExecution> {
  const fail = (outcome: ToolCallLog["outcome"], error: string) => failedExecution(block, outcome, error);

  if (block.name !== SEARCH_TOOL_NAME) return fail("unknown_tool", `Unknown tool "${block.name}".`);

  // The API does not validate tool inputs: Zod does, and the model reads the error to fix its call.
  const parsed = SearchParamsSchema.safeParse(block.input);
  if (!parsed.success) return fail("invalid", `Invalid parameters:\n${z.prettifyError(parsed.error)}`);

  try {
    const listings = await deps.search(block.input as SearchParams);
    return {
      result: { type: "tool_result", tool_use_id: block.id, content: JSON.stringify(listings.map(toToolListing)) },
      log: { input: block.input, outcome: "ok", resultIds: listings.map((l) => l.id) },
      listings,
    };
  } catch {
    // The real error stays server-side; the model only needs to know it can retry or apologise.
    return fail("failed", "The search failed. Try again once, or tell the user the search is unavailable.");
  }
}

/**
 * The tool-use loop: ask Claude, run the searches it requests, send back the results, until it
 * answers or `maxTurns` requests have been made. Then checks that every cited id was returned by
 * a search; if not, asks once for a corrected answer.
 */
export async function runAgent(
  deps: AgentDeps,
  question: string,
  options: { maxTurns?: number; onEvent?: (event: AgentEvent) => void } = {},
): Promise<AgentResult> {
  const maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
  const emit = options.onEvent ?? (() => {});
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];
  const seen = new Map<number, SearchResult>();
  const toolCalls: ToolCallLog[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let correctionAsked = false;
  let answer = "";

  const result = (status: AgentResult["status"], turns: number): AgentResult => {
    const cited = extractCitedIds(answer);
    return {
      status,
      answer,
      listings: cited.flatMap((id) => seen.get(id) ?? []),
      unknownIds: cited.filter((id) => !seen.has(id)),
      toolCalls,
      turns,
      usage,
    };
  };

  for (let turn = 1; turn <= maxTurns; turn++) {
    emit({ type: "turn", turn });
    const response = await deps.createMessage(
      { model: AGENT_MODEL, max_tokens: MAX_TOKENS, system: SYSTEM_PROMPT, tools: [SEARCH_TOOL], messages },
      (delta) => emit({ type: "text", delta }),
    );
    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    // The whole content goes back, thinking and tool_use blocks included: the API needs them next turn.
    messages.push({ role: "assistant", content: response.content });
    answer = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();

    if (response.stop_reason === "refusal") return result("refused", turn);
    // A cut-off response may hold a half-written tool input: never run it.
    if (response.stop_reason === "max_tokens") return result("truncated", turn);

    if (response.stop_reason === "tool_use") {
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      // Sequential on purpose: each search embeds its query, and Voyage's free tier allows 3 requests/min.
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        emit({ type: "search", input: block.input });
        // Every tool_use needs a result, so a call over the limit gets an error instead of being dropped.
        const execution =
          toolCalls.length < MAX_SEARCHES
            ? await executeToolCall(deps, block)
            : failedExecution(block, "over_limit", "Search limit reached. Answer now with the results you have.");
        emit({ type: "search_done", outcome: execution.log.outcome, count: execution.listings.length });
        toolResults.push(execution.result);
        toolCalls.push(execution.log);
        for (const listing of execution.listings) seen.set(listing.id, listing);
      }
      // All results of one turn in a single user message, as the API expects.
      messages.push({ role: "user", content: toolResults });
      continue;
    }

    // Guardrail: an id no search returned is a hallucinated listing. One correction, then give up.
    const unknownIds = extractCitedIds(answer).filter((id) => !seen.has(id));
    if (unknownIds.length > 0 && !correctionAsked && turn < maxTurns) {
      correctionAsked = true;
      messages.push({
        role: "user",
        content:
          `Your answer cites ${unknownIds.map((id) => `[#${id}]`).join(", ")}, which no search returned. ` +
          "Write your whole answer to the user again, as if it were your first one: cite only listings " +
          "returned by the tool, do not write those ids at all, and do not mention this correction.",
      });
      continue;
    }
    return result("answered", turn);
  }
  return result("max_turns", maxTurns);
}
