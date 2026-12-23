import crypto from "node:crypto";
import { z } from "zod";
import { q } from "./db";
import { CITY_CENTRE, normCity } from "./geo";
import { MAX_BUDGET, MAX_CITY } from "./guards";
import { fail } from "./errors";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
export type Diet = (typeof DIETS)[number];
export interface User {
  id: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number | null;
  lat: number;
  lng: number;
  address: string | null;
  email: string | null;
  password_hash: string | null;
}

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

const EmailIn = z.string().trim().toLowerCase().email().max(254);
const PasswordIn = z.string().min(8).max(128);
const AddressIn = z
  .string()
  .trim()
  .max(200)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s), "address cannot contain control characters")
  .transform((s) => (s === "" ? null : s));
const LatIn = z.number().finite().min(-90).max(90);
const LngIn = z.number().finite().min(-180).max(180);

export type PublicUser = Omit<User, "password_hash">;

export function publicUser(u: User): PublicUser {
  const { password_hash: _, ...rest } = u;
  return rest;
}

export const LoginIn = z.object({
  email: EmailIn,
  password: PasswordIn,
});
export type LoginInput = z.infer<typeof LoginIn>;

export const SignupIn = z
  .object({
    email: EmailIn,
    password: PasswordIn,
    diet: z.enum(DIETS),
    allergens: AllergensIn.default([]),
    city: CityIn,
    budget: BudgetIn.optional(),
    name: NameIn.optional(),
    address: AddressIn.nullable().optional(),
    lat: LatIn.optional(),
    lng: LngIn.optional(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), "lat and lng must be supplied together");
export type SignupInput = z.infer<typeof SignupIn>;

export const ProfileIn = z.object({
  diet: z.enum(DIETS),
  allergens: AllergensIn.default([]),
  city: CityIn,
  budget: BudgetIn.optional(),
  name: NameIn.optional(),
});
export type ProfileInput = z.infer<typeof ProfileIn>;

// PATCH schema has no defaults: omitted fields must stay omitted so the route keeps the existing value.
export const ProfilePatchIn = z
  .object({
    diet: z.enum(DIETS).optional(),
    allergens: AllergensIn.optional(),
    city: CityIn.optional(),
    budget: BudgetIn.optional(),
    name: NameIn.optional(),
    address: AddressIn.nullable().optional(),
    lat: LatIn.optional(),
    lng: LngIn.optional(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), "lat and lng must be supplied together");
export type ProfilePatchInput = z.infer<typeof ProfilePatchIn>;

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

// Salted scrypt password hash: stores "salt$hash" so the same password differs per user.
function hashPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64);
  return { salt, hash: derived.toString("hex") };
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split("$");
  if (!salt || !hash) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    return derived.toString("hex") === hash;
  } catch {
    return false;
  }
}

export async function createUser(p: ProfileInput): Promise<{ token: string; user: User }> {
  const token = "tw_" + crypto.randomBytes(24).toString("base64url");
  const id = crypto.randomUUID();
  const [lat, lng] = CITY_CENTRE[p.city.toLowerCase()];
  await q(
    "INSERT INTO users(id,token_hash,name,diet,allergens,city,budget,lat,lng) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [id, hash(token), p.name ?? null, p.diet, p.allergens, p.city, p.budget ?? null, lat, lng]);
  return { token, user: { id, diet: p.diet, allergens: p.allergens, city: p.city, budget: p.budget ?? null, lat, lng, address: null, email: null, password_hash: null } };
}

export async function signup(p: SignupInput): Promise<{ token: string; user: PublicUser }> {
  const [existing] = await q("SELECT id FROM users WHERE email = $1", [p.email]);
  if (existing) {
    fail("invalid_input", "An account already exists with that email.", "Use a different email or log in.");
  }
  const token = "tw_" + crypto.randomBytes(24).toString("base64url");
  const id = crypto.randomUUID();
  const [lat, lng] =
    p.lat !== undefined && p.lng !== undefined
      ? [p.lat, p.lng]
      : CITY_CENTRE[p.city.toLowerCase()];
  const { salt, hash: passwordHash } = hashPassword(p.password);
  await q(
    `INSERT INTO users(id,token_hash,name,diet,allergens,city,budget,lat,lng,address,email,password_hash)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, hash(token), p.name ?? null, p.diet, p.allergens, p.city, p.budget ?? null, lat, lng, p.address ?? null, p.email, `${salt}$${passwordHash}`]);
  return {
    token,
    user: {
      id,
      diet: p.diet,
      allergens: p.allergens,
      city: p.city,
      budget: p.budget ?? null,
      lat,
      lng,
      address: p.address ?? null,
      email: p.email,
    },
  };
}

export async function login(email: string, password: string): Promise<{ token: string; user: PublicUser }> {
  const [row] = await q("SELECT * FROM users WHERE email = $1", [email]);
  if (!row) {
    fail("unauthorized", "Invalid email or password.", "Check your email and try again.");
  }
  const passwordHash = row.password_hash as string | null;
  if (!passwordHash || !verifyPassword(password, passwordHash)) {
    fail("unauthorized", "Invalid email or password.", "Check your email and try again.");
  }

  // Rotate the token: issue a new bearer token and invalidate the old one.
  const token = "tw_" + crypto.randomBytes(24).toString("base64url");
  await q("UPDATE users SET token_hash = $1 WHERE id = $2", [hash(token), row.id]);

  const [lat, lng] = Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lng))
    ? [Number(row.lat), Number(row.lng)]
    : CITY_CENTRE[(row.city as string)?.toLowerCase() ?? "bengaluru"];
  return {
    token,
    user: {
      id: row.id,
      diet: row.diet as Diet,
      allergens: Array.isArray(row.allergens) ? row.allergens : [],
      city: row.city as string,
      budget: row.budget ?? null,
      lat,
      lng,
      address: row.address ?? null,
      email: row.email ?? null,
    },
  };
}

export async function userFromToken(token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  const r = await q("SELECT id,diet,allergens,city,budget,lat,lng,address,email,password_hash FROM users WHERE token_hash=$1", [hash(token)]);
  if (r[0]) {
    const row = r[0] as User;
    return row;
  }
  return null;
}
export const bearer = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
export async function authUser(req: Request) { return userFromToken(bearer(req)); }
