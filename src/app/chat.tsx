"use client";

import { type FormEvent, useRef, useState } from "react";
import {
  type ChatEvent,
  createNdjsonParser,
  describeSearchParts,
  formatPrice,
  splitCitations,
} from "@/core/chat-stream";
import type { SearchResult } from "@/core/search";

const EXAMPLES = [
  "Un T3 lumineux à Lyon sans ascenseur, moins de 400\u00a0000\u00a0€",
  "Une maison avec jardin à louer à Bordeaux, 1\u00a0500\u00a0€ par mois maximum",
  "Un appartement calme près des transports à Paris, avec balcon",
];

const MAX_QUESTION_LENGTH = 500;

type Search = { criteria: string[]; outcome?: string; count?: number };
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
      return { ...state, searches: [...state.searches, { criteria: describeSearchParts(event.input) }] };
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
    <div className="flex flex-col gap-10">
      <form onSubmit={onSubmit} className="flex flex-col gap-6">
        <div className="rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-colors duration-150 ease-out focus-within:border-accent">
          <label htmlFor="question" className="sr-only">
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
            placeholder="Ville, budget, nombre de pièces, ce qui compte pour vous"
            className="block w-full resize-none bg-transparent px-4 pt-4 text-base leading-6 outline-none placeholder:text-ink-3"
          />
          <div className="flex items-center justify-between gap-4 px-4 pt-2 pb-3">
            <span className="hidden text-xs text-ink-3 sm:inline">
              <kbd className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-[11px]">Entrée</kbd>{" "}
              pour lancer,{" "}
              <kbd className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-[11px]">Maj</kbd> +{" "}
              <kbd className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-[11px]">Entrée</kbd>{" "}
              pour une nouvelle ligne
            </span>
            <button
              type="submit"
              disabled={running || question.trim().length < 3}
              className="ml-auto h-9 rounded-lg bg-accent px-4 text-sm font-medium text-on-accent transition-[opacity,transform] duration-150 ease-out active:scale-[0.98] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {running ? "Recherche…" : "Rechercher"}
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm text-ink-3">Essayer</p>
          <ul className="-mx-3 flex flex-col">
            {EXAMPLES.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    setQuestion(example);
                    void ask(example);
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-[15px] text-ink-2 transition-colors duration-150 ease-out hover:bg-raised hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </form>

      {state.phase !== "idle" && (
        <section aria-live="polite" className="animate-rise flex flex-col gap-6">
          {state.searches.length > 0 && <SearchTrace searches={state.searches} />}

          {running && !answer && state.searches.length === 0 && (
            <p className="text-sm text-ink-3">L&apos;assistant lit votre demande…</p>
          )}

          {answer && (
            <p className="text-[17px] leading-8 whitespace-pre-line">
              <Answer text={answer} knownIds={state.done ? new Set(listings.map((l) => l.id)) : null} />
            </p>
          )}

          {state.done && STATUS_NOTES[state.done.status] && (
            <p className="text-sm text-warn">{STATUS_NOTES[state.done.status]}</p>
          )}
          {state.phase === "error" && <p className="text-sm text-danger">{state.error}</p>}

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
 * What Claude actually searched: one row per tool call, each criterion it extracted as a tag, then
 * the outcome. This is the proof that the answer comes from a search, so it is shown first.
 */
function SearchTrace({ searches }: { searches: Search[] }) {
  return (
    <ol className="flex flex-col rounded-xl border border-line bg-surface">
      {searches.map((search, i) => (
        <li key={i} className="flex flex-col gap-3 border-line px-4 py-3 not-first:border-t sm:flex-row sm:items-start">
          <span className="shrink-0 pt-1 font-mono text-xs text-ink-3 sm:w-24">Recherche {i + 1}</span>
          <ul className="flex flex-1 flex-wrap gap-1.5">
            {(search.criteria.length > 0 ? search.criteria : ["toutes les annonces"]).map((criterion) => (
              <li
                key={criterion}
                className="rounded-md border border-line bg-raised px-2 py-0.5 font-mono text-xs leading-5 text-ink-2"
              >
                {criterion}
              </li>
            ))}
          </ul>
          <span className="shrink-0 pt-1 font-mono text-xs text-ink-2 tabular-nums">
            {search.outcome === undefined
              ? "en cours…"
              : search.outcome === "ok"
                ? `${search.count} annonce${search.count === 1 ? "" : "s"}`
                : search.outcome === "over_limit"
                  ? "limite atteinte"
                  : "échec, nouvel essai"}
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * Answer text with [#id] citations as links to the listing cards. While streaming (`knownIds`
 * null), citations are shown but not linked: the guardrail has not checked them yet.
 */
function Answer({ text, knownIds }: { text: string; knownIds: Set<number> | null }) {
  return splitCitations(text).map((segment, i) => {
    if (segment.type === "text") return <span key={i}>{segment.text}</span>;
    const tag = "mx-0.5 rounded-md border px-1.5 py-0.5 align-[1px] font-mono text-xs whitespace-nowrap";
    return knownIds?.has(segment.id) ? (
      <a
        key={i}
        href={`#listing-${segment.id}`}
        className={`${tag} border-accent/30 text-accent-ink transition-colors duration-150 ease-out hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-accent`}
      >
        Réf. {segment.id}
      </a>
    ) : (
      <span key={i} className={`${tag} border-line text-ink-3`}>
        Réf. {segment.id}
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

// Colours of the French energy label (DPE), from A (green) to G (red): the one place where several
// hues appear, because each one means a class.
const ENERGY_COLORS: Record<SearchResult["energyClass"], string> = {
  A: "bg-[#009c6d] text-white",
  B: "bg-[#52b153] text-[#1f1b16]",
  C: "bg-[#78bd76] text-[#1f1b16]",
  D: "bg-[#f4e70f] text-[#1f1b16]",
  E: "bg-[#f0b50f] text-[#1f1b16]",
  F: "bg-[#eb8235] text-[#1f1b16]",
  G: "bg-[#d7221f] text-white",
};

function ListingCard({ listing }: { listing: SearchResult }) {
  const amenities = AMENITY_LABELS.filter(([key]) => listing[key]).map(([, label]) => label);
  return (
    <li
      id={`listing-${listing.id}`}
      className="flex scroll-mt-6 flex-col gap-3 rounded-xl border border-line bg-surface p-5 transition-colors duration-150 ease-out target:border-accent"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-xs text-ink-3">Réf. {listing.id}</span>
        <span className="flex items-center gap-1.5 text-xs text-ink-3" title={`Classe énergie ${listing.energyClass}`}>
          DPE
          <span
            className={`flex size-5 items-center justify-center rounded font-mono text-xs font-medium ${ENERGY_COLORS[listing.energyClass]}`}
          >
            {listing.energyClass}
          </span>
        </span>
      </div>
      <div className="flex flex-col gap-1">
        <h2 className="text-[15px] leading-6 font-medium">{listing.title}</h2>
        <p className="text-2xl leading-8 font-medium tabular-nums">
          {formatPrice(listing.price, listing.transactionType)}
        </p>
      </div>
      <p className="text-sm text-ink-2">
        {PROPERTY_TYPES[listing.propertyType]} · {listing.city} · {listing.rooms} pièces · {listing.squareMeters} m²
        {amenities.length > 0 && <> · {amenities.join(" · ")}</>}
      </p>
      <p className="line-clamp-3 text-sm leading-6 text-ink-2">{listing.description}</p>
    </li>
  );
}
