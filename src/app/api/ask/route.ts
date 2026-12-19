import { z } from "zod";
import { removeUnknownCitations, runAgent } from "@/core/agent";
import { type ChatEvent, encodeEvent } from "@/core/chat-stream";
import { createAgentDeps } from "@/server/agent-deps";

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
  const parsed = QuestionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "La question doit faire entre 3 et 500 caractères." }, { status: 400 });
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
