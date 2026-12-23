import crypto from "node:crypto";
import { z } from "zod";
import { q } from "./db";
import { CITY_CENTRE, normCity } from "./geo";
import { MAX_BUDGET, MAX_CITY } from "./guards";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export type Diet = (typeof DIETS)[number];
export interface User { id: string; diet: Diet; allergens: string[]; city: string; budget: number | null; lat: number; lng: number; address: string | null; }

const ALLERGEN_ALIASES: Record<string, string> = {
  nut: "tree_nut",
  nuts: "tree_nut",
  tree_nuts: "tree_nut",
  peanuts: "peanut",
  eggs: "egg",
  milk: "dairy",
  soya: "soy",
};
const normAllergen = (a: string) => {
  const key = a.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ALLERGEN_ALIASES[key] ?? key;
};

const AllergenIn = z.string().trim().min(1).max(32);
const AllergensIn = z
  .array(AllergenIn)
  .max(ALLERGENS.length)
  .transform((list) => [...new Set(list.map(normAllergen).filter(Boolean))])
  .refine((list) => list.every((a) => (ALLERGENS as readonly string[]).includes(a)), "unsupported allergen");
const CityIn = z
  .string()
  .trim()
  .max(MAX_CITY)
  .refine((c) => normCity(c) !== null, "unsupported city")
  .transform((c) => normCity(c)!);
const BudgetIn = z.number().int().positive().max(MAX_BUDGET);
const NameIn = z.string().trim().max(80);

export const ProfileIn = z.object({
  diet: z.enum(DIETS),
  allergens: AllergensIn.default([]),
  city: CityIn,
  budget: BudgetIn.optional(),
  name: NameIn.optional(),
});
export type ProfileInput = z.infer<typeof ProfileIn>;

// PATCH schema has no defaults: omitted fields must stay omitted so the route keeps the existing value.
export const ProfilePatchIn = z.object({
  diet: z.enum(DIETS).optional(),
  allergens: AllergensIn.optional(),
  city: CityIn.optional(),
  budget: BudgetIn.optional(),
  name: NameIn.optional(),
});
export type ProfilePatchInput = z.infer<typeof ProfilePatchIn>;

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

export async function createUser(p: ProfileInput): Promise<{ token: string; user: User }> {
  const token = "tw_" + crypto.randomBytes(24).toString("base64url");
  const id = crypto.randomUUID();
  const [lat, lng] = CITY_CENTRE[p.city.toLowerCase()];
  await q(
    "INSERT INTO users(id,token_hash,name,diet,allergens,city,budget,lat,lng) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id, hash(token), p.name ?? null, p.diet, p.allergens, p.city, p.budget ?? null, lat, lng]);
  return { token, user: { id, diet: p.diet, allergens: p.allergens, city: p.city, budget: p.budget ?? null, lat, lng, address: null } };
}

export async function userFromToken(token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  const r = await q("SELECT id,diet,allergens,city,budget,lat,lng,address FROM users WHERE token_hash=$1", [hash(token)]);
  return (r[0] as User) ?? null;
}
export const bearer = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
export async function authUser(req: Request) { return userFromToken(bearer(req)); }
