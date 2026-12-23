import { q } from "@/lib/db";
import { ProfilePatchIn, publicUser } from "@/lib/auth";
import { CITY_CENTRE } from "@/lib/geo";
import { json, withUser } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = (req: Request) => withUser(req, async (u) => json(publicUser(u)));

export const PATCH = (req: Request) =>
  withUser(req, async (u) => {
    const body = ProfilePatchIn.safeParse(await req.json().catch(() => null));
    if (!body.success) {
      return json(
        { error: "invalid_input", message: "Invalid profile.", hint: "Check diet, city, budget, allergens, address and coordinates.", issues: body.error.issues },
        400,
      );
    }
    const hasCoords = body.data.lat !== undefined && body.data.lng !== undefined;
    const cityChanged = body.data.city !== undefined && body.data.city.toLowerCase() !== u.city.toLowerCase();
    // Explicit coords win; otherwise a city change resets to the new city centre; address-only keeps existing coords.
    const [lat, lng] = hasCoords
      ? [body.data.lat!, body.data.lng!]
      : cityChanged
        ? CITY_CENTRE[body.data.city!.toLowerCase()]
        : [u.lat, u.lng];
    const next = { ...u, ...body.data, lat, lng };
    await q(
      "UPDATE users SET diet=$2, allergens=$3, city=$4, budget=$5, lat=$6, lng=$7, address=$8 WHERE id=$1",
      [u.id, next.diet, next.allergens, next.city, next.budget ?? null, lat, lng, next.address ?? null],
    );
    return json(publicUser(next));
  });
