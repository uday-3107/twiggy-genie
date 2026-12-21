import { getMenu } from "@/lib/commerce";
import { json, withUser } from "@/lib/http";
export const dynamic = "force-dynamic";
export const GET = (req: Request, ctx: { params: Promise<{ id: string }> }) => withUser(req, async (u) => {
  const { id } = await ctx.params;
  const s = new URL(req.url).searchParams;
  const m = await getMenu(u, id, { max_price: s.get("max_price") ? Number(s.get("max_price")) : undefined,
    query: s.get("q") ?? undefined, safe_only: s.get("safe_only") === "true",
    spice_min: s.get("spice_min") ? Number(s.get("spice_min")) : undefined });
  return m ? json(m) : json({ error: "not_found" }, 404);
});
