import { q } from "@/lib/db";
import { ProfileIn } from "@/lib/auth";
import { json, withUser } from "@/lib/http";
export const dynamic = "force-dynamic";
export const GET = (req: Request) => withUser(req, async (u) => json(u));
export const PATCH = (req: Request) => withUser(req, async (u) => {
  const b = ProfileIn.partial().safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "invalid_profile", issues: b.error.issues }, 400);
  const n = { ...u, ...b.data };
  await q("UPDATE users SET diet=$2,allergens=$3,city=$4,budget=$5 WHERE id=$1", [u.id, n.diet, n.allergens, n.city, n.budget ?? null]);
  return json(n);
});
