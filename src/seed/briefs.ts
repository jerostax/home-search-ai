import { EnergyClass, PropertyType, TransactionType } from "@/generated/prisma/enums";
import { between, chance, createRandom, pick, weighted, type Random } from "./random";

// Facts of a fictional listing, drawn by code so numbers stay realistic and consistent.
// The LLM only writes the text (title, description, address) around these facts.
export type ListingBrief = {
  briefId: number;
  city: string;
  postalCode: string;
  propertyType: PropertyType;
  transactionType: TransactionType;
  rooms: number;
  bedrooms: number;
  bathrooms: number;
  squareMeters: number;
  price: number;
  energyClass: EnergyClass;
  hasBalcony: boolean;
  hasGarden: boolean;
  hasParking: boolean;
  hasPool: boolean;
  hasElevator: boolean;
  /** Qualities the description must convey: semantic variety now, ground truth for evals later. */
  highlights: string[];
};

type City = {
  name: string;
  weight: number;
  postalCodes: readonly string[];
  /** Rough market averages, € per m²: sale price and monthly rent. */
  salePerM2: number;
  rentPerM2: number;
  houseShare: number;
  poolShare: number;
};

const range = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`);

export const CITIES: readonly City[] = [
  { name: "Paris", weight: 20, postalCodes: range("750", 20), salePerM2: 9500, rentPerM2: 30, houseShare: 0.03, poolShare: 0.02 },
  { name: "Lyon", weight: 15, postalCodes: range("690", 9), salePerM2: 4800, rentPerM2: 16, houseShare: 0.2, poolShare: 0.1 },
  { name: "Marseille", weight: 12, postalCodes: range("130", 16), salePerM2: 3600, rentPerM2: 14, houseShare: 0.3, poolShare: 0.35 },
  { name: "Bordeaux", weight: 12, postalCodes: ["33000", "33100", "33200", "33300", "33800"], salePerM2: 4500, rentPerM2: 15, houseShare: 0.35, poolShare: 0.25 },
  { name: "Nantes", weight: 10, postalCodes: ["44000", "44100", "44200", "44300"], salePerM2: 3700, rentPerM2: 14, houseShare: 0.35, poolShare: 0.1 },
  { name: "Lille", weight: 10, postalCodes: ["59000", "59160", "59260", "59777", "59800"], salePerM2: 3600, rentPerM2: 15, houseShare: 0.3, poolShare: 0.05 },
  { name: "Toulouse", weight: 11, postalCodes: ["31000", "31100", "31200", "31300", "31400", "31500"], salePerM2: 3700, rentPerM2: 13.5, houseShare: 0.35, poolShare: 0.3 },
  { name: "Nice", weight: 10, postalCodes: ["06000", "06100", "06200", "06300"], salePerM2: 5300, rentPerM2: 19, houseShare: 0.2, poolShare: 0.35 },
];

const ENERGY_WEIGHTS = [
  ["A", 3], ["B", 7], ["C", 18], ["D", 30], ["E", 22], ["F", 12], ["G", 8],
] as const satisfies readonly (readonly [EnergyClass, number])[];

const APARTMENT_ROOMS = [[1, 12], [2, 28], [3, 30], [4, 20], [5, 10]] as const;
const HOUSE_ROOMS = [[3, 15], [4, 30], [5, 30], [6, 15], [7, 10]] as const;

export const HIGHLIGHTS = [
  "très lumineux", "calme absolu", "vue dégagée", "à rénover", "refait à neuf",
  "proche des transports", "idéal famille", "atypique", "investissement locatif",
  "proche des commerces", "quartier animé", "charme de l'ancien", "architecture contemporaine",
  "cour intérieure", "proche des écoles", "vue mer", "parquet et moulures",
  "cuisine ouverte", "traversant", "dernier étage",
] as const;

function draw(random: Random, briefId: number): ListingBrief {
  const city = weighted(random, CITIES.map((c) => [c.name, c.weight] as const));
  const c = CITIES.find((x) => x.name === city)!;
  const propertyType: PropertyType = chance(random, c.houseShare) ? "HOUSE" : "APARTMENT";
  const transactionType: TransactionType = chance(random, 0.65) ? "SALE" : "RENT";
  const isHouse = propertyType === "HOUSE";

  const rooms = weighted(random, isHouse ? HOUSE_ROOMS : APARTMENT_ROOMS);
  // French "pièces" count the living room: a T3 usually has 2 bedrooms, a studio none.
  const bedrooms = rooms === 1 ? 0 : rooms >= 5 && chance(random, 0.4) ? rooms - 2 : rooms - 1;
  const bathrooms = rooms >= 5 || (isHouse && rooms >= 4 && chance(random, 0.5)) ? 2 : 1;
  const squareMeters = Math.round(
    rooms * between(random, isHouse ? 20 : 16, isHouse ? 32 : 26) + between(random, 5, 15),
  );

  const energyClass = weighted(random, ENERGY_WEIGHTS);
  const energyFactor = energyClass === "F" || energyClass === "G" ? 0.9 : 1;
  const price =
    transactionType === "SALE"
      ? Math.round((squareMeters * c.salePerM2 * between(random, 0.8, 1.25) * energyFactor) / 1000) * 1000
      : Math.round((squareMeters * c.rentPerM2 * between(random, 0.85, 1.2)) / 10) * 10;

  const highlights = [pick(random, HIGHLIGHTS)];
  if (chance(random, 0.5)) {
    const second = pick(random, HIGHLIGHTS);
    if (!highlights.includes(second)) highlights.push(second);
  }
  // Keep highlights compatible with the facts.
  const compatible = highlights.filter(
    (h) => (h !== "vue mer" || c.name === "Marseille" || c.name === "Nice") && (h !== "dernier étage" || !isHouse),
  );

  return {
    briefId,
    city: c.name,
    postalCode: pick(random, c.postalCodes),
    propertyType,
    transactionType,
    rooms,
    bedrooms,
    bathrooms,
    squareMeters,
    price,
    energyClass,
    hasBalcony: chance(random, isHouse ? 0.15 : 0.45),
    hasGarden: chance(random, isHouse ? 0.85 : 0.05),
    hasParking: chance(random, isHouse ? 0.75 : 0.35),
    hasPool: chance(random, isHouse ? c.poolShare : 0.02),
    hasElevator: !isHouse && chance(random, 0.6),
    highlights: compatible.length > 0 ? compatible : ["proche des commerces"],
  };
}

/** Deterministic: the same count and seed always give the same briefs. */
export function buildBriefs(count: number, seed: number): ListingBrief[] {
  const random = createRandom(seed);
  return Array.from({ length: count }, (_, i) => draw(random, i + 1));
}
