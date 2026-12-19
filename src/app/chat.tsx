"use client";

import { type FormEvent, useRef, useState } from "react";
import {
  type ChatEvent,
  createNdjsonParser,
  describeSearch,
  formatPrice,
  splitCitations,
} from "@/core/chat-stream";
import type { SearchResult } from "@/core/search";

const EXAMPLES = [
  "Un T3 lumineux à Lyon sans ascenseur, moins de 400 000 €",
  "Une maison avec jardin à louer à Bordeaux, 1 500 € par mois maximum",
  "Un appartement calme près des transports à Paris, avec balcon",
];

const MAX_QUESTION_LENGTH = 500;

type Search = { label: string; outcome?: string; count?: number };
type Done = Extract<ChatEvent, { type: "done" }>;

type State = {
  phase: "idle" | "running" | "done" | "error";
  searches: Search[];
  // Text of the current turn while streaming; replaced at each new turn (see AgentEvent).
  draft: string;
  done?: Done;
  error?: string;
};

const INITIAL: State = { phase: "idle", searches: [], draft: "" };

/** Applies one stream event to the UI state. */
function reduce(state: State, event: ChatEvent): State {
  switch (event.type) {
    case "turn":
      return { ...state, draft: "" };
    case "text":
      return { ...state, draft: state.draft + event.delta };
    case "search":
      return { ...state, searches: [...state.searches, { label: describeSearch(event.input) }] };
    case "search_done": {
      const searches = [...state.searches];
      const last = searches.at(-1);
      if (last) searches[searches.length - 1] = { ...last, outcome: event.outcome, count: event.count };
      return { ...state, searches };
    }
    case "done":
      return { ...state, phase: "done", done: event };
    case "error":
      return { ...state, phase: "error", error: event.message };
  }
}

const STATUS_NOTES: Partial<Record<Done["status"], string>> = {
  max_turns: "La recherche a été interrompue avant la fin : la réponse peut être incomplète.",
  truncated: "La réponse a été coupée.",
  refused: "L'assistant n'a pas pu répondre à cette demande.",
};

export function Chat() {
  const [question, setQuestion] = useState("");
  const [state, setState] = useState<State>(INITIAL);
  const abortRef = useRef<AbortController | null>(null);

  async function ask(text: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ ...INITIAL, phase: "running" });

    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "La recherche a échoué. Réessayez dans une minute.");
      }

      const parse = createNdjsonParser();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const events = parse(value);
        setState((s) => events.reduce(reduce, s));
      }
      // A stream that ends without `done` or `error` was cut (timeout, network).
      setState((s) => (s.phase === "running" ? { ...s, phase: "error", error: "La connexion a été coupée." } : s));
    } catch (error) {
      if (controller.signal.aborted) return;
      setState((s) => ({ ...s, phase: "error", error: error instanceof Error ? error.message : String(error) }));
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (text.length >= 3 && state.phase !== "running") void ask(text);
  }

  const running = state.phase === "running";
  const answer = state.done?.answer ?? state.draft;
  const listings = state.done?.listings ?? [];

  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={onSubmit} className="flex flex-col gap-3">
        <label htmlFor="question" className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Décrivez le logement que vous cherchez
        </label>
        <textarea
          id="question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) onSubmit(e);
          }}
          maxLength={MAX_QUESTION_LENGTH}
          rows={3}
          placeholder={EXAMPLES[0]}
          className="w-full resize-none rounded-lg border border-zinc-300 bg-white px-4 py-3 text-base outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:focus:border-zinc-300"
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={running || question.trim().length < 3}
            className="rounded-lg bg-zinc-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {running ? "Recherche…" : "Rechercher"}
          </button>
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              disabled={running}
              onClick={() => {
                setQuestion(example);
                void ask(example);
              }}
              className="rounded-full border border-zinc-300 px-3 py-1 text-xs text-zinc-600 hover:border-zinc-500 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-400"
            >
              {example}
            </button>
          ))}
        </div>
      </form>

      {state.phase !== "idle" && (
        <section aria-live="polite" className="flex flex-col gap-4">
          {state.searches.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm text-zinc-500">
              {state.searches.map((search, i) => (
                <li key={i}>
                  Recherche : {search.label}
                  {search.outcome === undefined
                    ? " …"
                    : search.outcome === "ok"
                      ? ` → ${search.count} annonce${search.count === 1 ? "" : "s"}`
                      : " → échec, l'assistant corrige sa recherche"}
                </li>
              ))}
            </ul>
          )}

          {running && !answer && state.searches.length === 0 && (
            <p className="text-sm text-zinc-500">L&apos;assistant lit votre demande…</p>
          )}

          {answer && (
            <p className="whitespace-pre-line leading-7">
              <Answer text={answer} knownIds={state.done ? new Set(listings.map((l) => l.id)) : null} />
            </p>
          )}

          {state.done && STATUS_NOTES[state.done.status] && (
            <p className="text-sm text-amber-700 dark:text-amber-400">{STATUS_NOTES[state.done.status]}</p>
          )}
          {state.phase === "error" && <p className="text-sm text-red-600 dark:text-red-400">{state.error}</p>}

          {listings.length > 0 && (
            <ul className="grid gap-4 sm:grid-cols-2">
              {listings.map((listing) => (
                <ListingCard key={listing.id} listing={listing} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * Answer text with [#id] citations as links to the listing cards. While streaming (`knownIds`
 * null), citations are shown but not linked: the guardrail has not checked them yet.
 */
function Answer({ text, knownIds }: { text: string; knownIds: Set<number> | null }) {
  return splitCitations(text).map((segment, i) => {
    if (segment.type === "text") return <span key={i}>{segment.text}</span>;
    const chip = "rounded bg-zinc-200 px-1.5 py-0.5 text-xs font-medium dark:bg-zinc-800";
    return knownIds?.has(segment.id) ? (
      <a key={i} href={`#listing-${segment.id}`} className={`${chip} hover:bg-zinc-300 dark:hover:bg-zinc-700`}>
        #{segment.id}
      </a>
    ) : (
      <span key={i} className={`${chip} opacity-60`}>
        #{segment.id}
      </span>
    );
  });
}

const PROPERTY_TYPES: Record<SearchResult["propertyType"], string> = {
  APARTMENT: "Appartement",
  HOUSE: "Maison",
};

const AMENITY_LABELS = [
  ["hasBalcony", "Balcon"],
  ["hasGarden", "Jardin"],
  ["hasParking", "Parking"],
  ["hasPool", "Piscine"],
  ["hasElevator", "Ascenseur"],
] as const;

function ListingCard({ listing }: { listing: SearchResult }) {
  const amenities = AMENITY_LABELS.filter(([key]) => listing[key]).map(([, label]) => label);
  return (
    <li
      id={`listing-${listing.id}`}
      className="flex scroll-mt-6 flex-col gap-2 rounded-xl border border-zinc-200 p-4 target:border-zinc-900 dark:border-zinc-800 dark:target:border-zinc-300"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-medium leading-snug">{listing.title}</h2>
        <span className="shrink-0 text-xs text-zinc-500">#{listing.id}</span>
      </div>
      <p className="text-lg font-semibold">{formatPrice(listing.price, listing.transactionType)}</p>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {PROPERTY_TYPES[listing.propertyType]} · {listing.city} · {listing.rooms} pièces ·{" "}
        {listing.squareMeters} m² · DPE {listing.energyClass}
      </p>
      {amenities.length > 0 && <p className="text-xs text-zinc-500">{amenities.join(" · ")}</p>}
      <p className="line-clamp-3 text-sm text-zinc-600 dark:text-zinc-400">{listing.description}</p>
    </li>
  );
}
