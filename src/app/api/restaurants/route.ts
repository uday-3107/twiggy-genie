import { searchRestaurants } from "@/lib/commerce";
import { json, withUser } from "@/lib/http";
export const dynamic = "force-dynamic";
export const GET = (req: Request) => withUser(req, async (u) => {
  const s = new URL(req.url).searchParams;
  const num = (k: string) => (s.get(k) ? Number(s.get(k)) : undefined);
  return json(await searchRestaurants(u, {
    city: s.get("city") ?? undefined, cuisine: s.get("cuisine") ?? undefined, query: s.get("q") ?? undefined,
    max_price_band: num("max_price_band"), min_rating: num("min_rating"), max_eta_minutes: num("max_eta"),
    open_only: s.get("open_only") === "true", safe_only: s.get("safe_only") !== "false",
  }));
});
