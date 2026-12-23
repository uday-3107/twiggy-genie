import { z } from "zod";
import { MAX_QTY, addToCart, clearCart, viewCart } from "@/lib/cart";
import { json, withUser } from "@/lib/http";
import { MAX_ID } from "@/lib/guards";

export const dynamic = "force-dynamic";

const AddIn = z.object({
  dish_id: z.string().trim().min(1).max(MAX_ID),
  qty: z.number().int().min(1).max(MAX_QTY).default(1),
});

export const GET = (req: Request) => withUser(req, async (u) => json(await viewCart(u)));

export const POST = (req: Request) =>
  withUser(req, async (u) => {
    const body = AddIn.safeParse(await req.json().catch(() => null));
    if (!body.success) {
      return json(
        { error: "invalid_input", message: "Invalid cart input.", hint: "Send {dish_id, qty?} with a whole-number qty.", issues: body.error.issues },
        400,
      );
    }
    return json(await addToCart(u, body.data.dish_id, body.data.qty), 201);
  });

export const DELETE = (req: Request) => withUser(req, async (u) => json(await clearCart(u)));
