import { cancelOrder } from "@/lib/orders";
import { json, withUser } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  withUser(req, async (u) => {
    const { id } = await ctx.params;
    return json(await cancelOrder(u, id));
  });
