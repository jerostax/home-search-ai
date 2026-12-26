import { z } from "zod";
import { removeUnknownCitations, runAgent } from "@/core/agent";
import { type ChatEvent, encodeEvent } from "@/core/chat-stream";
import { checkRateLimit, rateLimitMessage } from "@/core/rate-limit";
import { createAgentDeps } from "@/server/agent-deps";
import { postgresRateLimitStore, visitorIdFrom } from "@/server/rate-limit-store";

// A question is a few Claude requests and searches (usually under 20 s); past this, Vercel stops it.
export const maxDuration = 60;

// Input guardrail: a short question, never a pasted document (the cost of a request grows with it).
const QuestionSchema = z.object({ question: z.string().trim().min(3).max(500) });

/**
 * POST { question } → NDJSON stream of ChatEvent: progress (turn, text, search…) as the agent runs,
 * then one `done` (or `error`) event. Errors after the stream started cannot change the HTTP
 * status any more, so they travel as an event.
 */
export async function POST(request: Request) {
  // Browsers let any site send a text/plain or form POST; JSON needs a CORS preflight, which this route
  // does not answer. So another site cannot spend its visitors' questions here.
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return Response.json({ error: "Content-Type must be application/json." }, { status: 415 });
  }

  const parsed = QuestionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "La question doit faire entre 3 et 500 caractères." }, { status: 400 });
  }

  // Checked after validation (an invalid question costs nothing) and before any paid call.
  let decision;
  try {
    decision = await checkRateLimit(postgresRateLimitStore, visitorIdFrom(request), new Date());
  } catch (error) {
    // Fail closed: without the counters, the demo is unprotected (and the search needs the same database).
    console.error("Rate limit check failed", error);
    return Response.json({ error: "Service indisponible. Réessayez dans une minute." }, { status: 503 });
  }
  if (!decision.allowed) {
    return Response.json(
      { error: rateLimitMessage(decision) },
      { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } },
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: ChatEvent) => controller.enqueue(encoder.encode(encodeEvent(event)));
      try {
        // request.signal fires when the user closes the page: the Claude request in flight stops too.
        const result = await runAgent(createAgentDeps({ signal: request.signal }), parsed.data.question, {
          onEvent: send,
        });
        const knownIds = new Set(result.listings.map((l) => l.id));
        if (result.unknownIds.length > 0) console.warn("Answer cited unknown listings", result.unknownIds);
        send({
          type: "done",
          status: result.status,
          answer: removeUnknownCitations(result.answer, knownIds),
          listings: result.listings,
          usage: result.usage,
          turns: result.turns,
        });
      } catch (error) {
        if (request.signal.aborted) return;
        // Details stay in the server logs; the user gets a generic message.
        console.error("Agent failed", error);
        send({ type: "error", message: "La recherche a échoué. Réessayez dans une minute." });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed: the client went away.
        }
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
