import { z } from "zod";
import { searchRestaurants } from "@/lib/commerce";
import { json, withUser } from "@/lib/http";
import { MAX_CITY, MAX_CUISINE, MAX_ORDER_ETA, MAX_QUERY } from "@/lib/guards";

export const dynamic = "force-dynamic";

const Query = z.object({
  city: z.string().trim().min(1).max(MAX_CITY).optional(),
  cuisine: z.string().trim().min(1).max(MAX_CUISINE).optional(),
  q: z.string().trim().min(1).max(MAX_QUERY).optional(),
  max_price_band: z.coerce.number().int().min(1).max(4).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta: z.coerce.number().int().positive().max(MAX_ORDER_ETA).optional(),
  open_only: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  safe_only: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const GET = (req: Request) => withUser(req, async (u) => {
  const s = new URL(req.url).searchParams;
  const parsed = Query.safeParse(Object.fromEntries(s.entries()));
  if (!parsed.success) {
    return json(
      {
        error: "invalid_input",
        message: "Invalid restaurant query.",
        hint: "Use documented filters with valid numbers, booleans and limits.",
        issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      400,
    );
  }
  return json(await searchRestaurants(u, {
    city: parsed.data.city,
    cuisine: parsed.data.cuisine,
    query: parsed.data.q,
    max_price_band: parsed.data.max_price_band,
    min_rating: parsed.data.min_rating,
    max_eta_minutes: parsed.data.max_eta,
    open_only: parsed.data.open_only,
    safe_only: parsed.data.safe_only,
    limit: parsed.data.limit,
  }));
});
