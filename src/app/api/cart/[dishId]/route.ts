import { removeFromCart } from "@/lib/cart";
import { json, withUser } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = (req: Request, ctx: { params: Promise<{ dishId: string }> }) =>
  withUser(req, async (u) => {
    const { dishId } = await ctx.params;
    return json(await removeFromCart(u, dishId));
  });
