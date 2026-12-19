// Wire format between the /api/ask route and the chat UI: one JSON event per line (NDJSON).
// Imported by a client component, so only type imports from the rest of the core (search.ts pulls
// in Prisma, which must stay out of the browser bundle).
import type { AgentEvent, AgentResult } from "./agent";
import type { SearchResult } from "./search";

export type ChatEvent =
  | AgentEvent
  | {
      type: "done";
      status: AgentResult["status"];
      // Answer with unknown citations removed; every remaining [#id] is in `listings`.
      answer: string;
      listings: SearchResult[];
      usage: AgentResult["usage"];
      turns: number;
    }
  | { type: "error"; message: string };

export function encodeEvent(event: ChatEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/**
 * Turns decoded text chunks into events. A network chunk can end in the middle of a line, so the
 * incomplete tail is kept until the next chunk completes it.
 */
export function createNdjsonParser() {
  let buffer = "";
  return (chunk: string): ChatEvent[] => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    return lines.filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as ChatEvent);
  };
}

export type AnswerSegment = { type: "text"; text: string } | { type: "citation"; id: number };

/** Splits an answer into plain text and [#id] citations, so the UI can render each citation as a link. */
export function splitCitations(text: string): AnswerSegment[] {
  const segments: AnswerSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[#(\d+)\]/g)) {
    if (match.index > last) segments.push({ type: "text", text: text.slice(last, match.index) });
    segments.push({ type: "citation", id: Number(match[1]) });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ type: "text", text: text.slice(last) });
  return segments;
}

const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });

export function formatPrice(price: number, transactionType: SearchResult["transactionType"]): string {
  return transactionType === "RENT" ? `${euros.format(price)} / mois` : euros.format(price);
}

const AMENITY_NAMES: Record<string, string> = {
  hasBalcony: "balcon",
  hasGarden: "jardin",
  hasParking: "parking",
  hasPool: "piscine",
  hasElevator: "ascenseur",
};

/**
 * Criteria of the search Claude ran, one per part, e.g. ["Lyon", "max 400 000 €", "3 pièces min",
 * "sans ascenseur", "« lumineux »"]. The input comes from the model and is not validated yet when
 * the event is sent: unknown or mistyped fields are skipped. Empty when there is no criterion.
 */
export function describeSearchParts(input: unknown): string[] {
  if (typeof input !== "object" || input === null) return [];
  const p = input as Record<string, unknown>;
  const num = (key: string) => (typeof p[key] === "number" ? (p[key] as number) : undefined);
  const parts: string[] = [];

  if (typeof p.city === "string") parts.push(p.city);
  if (p.transactionType === "RENT") parts.push("location");
  if (p.transactionType === "SALE") parts.push("achat");
  const [minPrice, maxPrice] = [num("minPrice"), num("maxPrice")];
  if (minPrice !== undefined) parts.push(`min ${euros.format(minPrice)}`);
  if (maxPrice !== undefined) parts.push(`max ${euros.format(maxPrice)}`);
  const [minRooms, maxRooms] = [num("minRooms"), num("maxRooms")];
  if (minRooms !== undefined) parts.push(`${minRooms} pièces min`);
  if (maxRooms !== undefined) parts.push(`${maxRooms} pièces max`);
  const minBedrooms = num("minBedrooms");
  if (minBedrooms !== undefined) parts.push(`${minBedrooms} chambres min`);
  const minSquareMeters = num("minSquareMeters");
  if (minSquareMeters !== undefined) parts.push(`${minSquareMeters} m² min`);
  for (const [key, name] of Object.entries(AMENITY_NAMES)) {
    if (p[key] === true) parts.push(`avec ${name}`);
    if (p[key] === false) parts.push(`sans ${name}`);
  }
  if (typeof p.query === "string") parts.push(`« ${p.query} »`);
  return parts;
}

/** The same criteria as one line, e.g. "Lyon · max 400 000 € · « lumineux »". */
export function describeSearch(input: unknown): string {
  const parts = describeSearchParts(input);
  return parts.length > 0 ? parts.join(" · ") : "toutes les annonces";
}
