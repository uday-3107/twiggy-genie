import { z } from "zod";
import { getMenu } from "@/lib/commerce";
import { json, withUser } from "@/lib/http";
import { fail } from "@/lib/errors";
import { MAX_ID, MAX_QUERY } from "@/lib/guards";

export const dynamic = "force-dynamic";

const Id = z.string().trim().min(1).max(MAX_ID);
const Query = z.object({
  max_price: z.coerce.number().int().positive().max(1_000_000).optional(),
  spice_min: z.coerce.number().int().min(0).max(5).optional(),
  q: z.string().trim().min(1).max(MAX_QUERY).optional(),
  safe_only: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
});

export const GET = (req: Request, ctx: { params: Promise<{ id: string }> }) => withUser(req, async (u) => {
  const { id } = await ctx.params;
  const parsedId = Id.safeParse(id);
  if (!parsedId.success) {
    fail("invalid_input", "Invalid restaurant id.", "Use a restaurant id from /api/restaurants.");
  }
  const s = new URL(req.url).searchParams;
  const parsed = Query.safeParse(Object.fromEntries(s.entries()));
  if (!parsed.success) {
    return json(
      {
        error: "invalid_input",
        message: "Invalid menu query.",
        hint: "Use valid max_price, spice_min, q and safe_only values.",
        issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      400,
    );
  }
  const m = await getMenu(u, parsedId.data, {
    max_price: parsed.data.max_price,
    query: parsed.data.q,
    safe_only: parsed.data.safe_only,
    spice_min: parsed.data.spice_min,
  });
  if (!m) {
    fail("not_found", `Restaurant ${parsedId.data} was not found.`, "Use a restaurant id from /api/restaurants.");
  }
  return json(m);
});
