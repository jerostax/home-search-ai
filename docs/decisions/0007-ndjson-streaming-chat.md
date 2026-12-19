# 0007 — Streaming the agent to the UI as NDJSON events

Date: 2026-12-19 · Status: accepted

## Context
Step 4 puts the tool-use loop (ADR 0006) behind a web page. A question takes 2 to 4 seconds and several Claude requests; the user should see progress (which search runs, the answer as it is written) rather than a spinner. Two things make plain text streaming insufficient: the searches are not text, and the citation guardrail can reject an answer after it was streamed and ask for a corrected one.

## Decision
- `runAgent` takes an `onEvent` callback and reports `turn`, `text` (deltas), `search` and `search_done` events. Each Claude request is streamed (`client.messages.stream` + `finalMessage()`), so the loop logic is unchanged.
- `POST /api/ask` validates the question with Zod (3 to 500 characters), runs the loop and writes one JSON event per line (NDJSON), then a final `done` event with the cleaned answer and the cited listings, or an `error` event with a generic message.
- A `turn` event tells the UI to replace the text of the previous turn: a preamble before a search, or an answer the guardrail rejected, disappears when the next turn starts.
- Display guardrail: the `done` answer goes through `removeUnknownCitations`, and the UI links a citation only once `done` has arrived. Listings shown are only those cited and returned by a search; `unknownIds` stay in the server logs.
- The request's `AbortSignal` is passed to the Anthropic SDK: when the user leaves, the request in flight stops.
- Off-topic requests are declined by the system prompt (one sentence, no tool call), checked by hand here and by the evals in step 5.

## Options considered
- **Vercel AI SDK** (`ai`, `useChat`): less code, but its own message protocol and a second abstraction over the Anthropic SDK, for a loop this project writes by hand on purpose.
- **Relaying the SDK stream** (`stream.toReadableStream()`): forwards raw Claude events, one request at a time; it does not carry searches, turns or the guardrail result.
- **Server-Sent Events**: same idea with `event:`/`data:` framing, useful with `EventSource` (GET only, automatic reconnect). A POST with `fetch` and NDJSON is simpler and reconnecting mid-question would rerun it anyway.
- **`eager_input_streaming` on the tool**: streams tool inputs as they are generated. Our inputs are a few dozen tokens, and the option removes the API's own validation of them; not worth it.

## Consequences
- Time to first visible progress is about 1 second (the search event), first answer text about 2.5 seconds, on Neon `dev`.
- No rate limiting yet: anyone who can reach the route spends tokens, bounded by the Anthropic workspace cap ($10/month) and Voyage's free tier (3 searches/min across all users, warning 7). Access protection is step 6.
- The UI and the route share `src/core/chat-stream.ts`, which imports only types from the rest of the core, so Prisma stays out of the browser bundle.
