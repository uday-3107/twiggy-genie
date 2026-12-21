import crypto from "node:crypto";
import { z } from "zod";
import { q } from "./db";
import { CITY_CENTRE, normCity } from "./geo";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export type Diet = (typeof DIETS)[number];
export interface User { id: string; diet: Diet; allergens: string[]; city: string; budget: number | null; lat: number; lng: number; address: string | null; }

const normAllergen = (a: string) => a.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/^nuts?$/, "tree_nut").replace(/^peanuts$/, "peanut");
export const ProfileIn = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).default([]).transform((a) => [...new Set(a.map(normAllergen).filter(Boolean))]),
  city: z.string().refine((c) => normCity(c) !== null, "unsupported city").transform((c) => normCity(c)!),
  budget: z.number().int().positive().optional(),
  name: z.string().max(80).optional(),
});
export type ProfileInput = z.infer<typeof ProfileIn>;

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
