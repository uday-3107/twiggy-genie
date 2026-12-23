import { z } from "zod";
import { listOrders, placeOrder } from "@/lib/orders";
import { json, withUser } from "@/lib/http";
import { MAX_ID } from "@/lib/guards";

export const dynamic = "force-dynamic";

const PlaceIn = z.object({
  confirmation_id: z.string().trim().min(1).max(MAX_ID),
  acknowledge: z.boolean().optional(),
});

export const GET = (req: Request) => withUser(req, async (u) => json(await listOrders(u)));

export const POST = (req: Request) =>
  withUser(req, async (u) => {
    const body = PlaceIn.safeParse(await req.json().catch(() => null));
    if (!body.success) {
      return json(
        { error: "invalid_input", message: "Invalid order input.", hint: "Send {confirmation_id, acknowledge?} from preview_order.", issues: body.error.issues },
        400,
      );
    }
    return json(await placeOrder(u, body.data.confirmation_id, { acknowledge: body.data.acknowledge }), 201);
  });
