import { q } from "@/lib/db";
import { ProfilePatchIn } from "@/lib/auth";
import { CITY_CENTRE } from "@/lib/geo";
import { json, withUser } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = (req: Request) => withUser(req, async (u) => json(u));

export const PATCH = (req: Request) =>
  withUser(req, async (u) => {
    const body = ProfilePatchIn.safeParse(await req.json().catch(() => null));
    if (!body.success) {
      return json(
        { error: "invalid_input", message: "Invalid profile.", hint: "Check diet, city, budget and allergens.", issues: body.error.issues },
        400,
      );
    }
    const next = { ...u, ...body.data };
    // A new city means a new ETA origin. Without this, distance and delivery stay stale.
    const [lat, lng] = CITY_CENTRE[next.city.toLowerCase()];
    await q(
      "UPDATE users SET diet=$2, allergens=$3, city=$4, budget=$5, lat=$6, lng=$7 WHERE id=$1",
      [u.id, next.diet, next.allergens, next.city, next.budget ?? null, lat, lng],
    );
    return json({ ...next, lat, lng });
  });
