import { previewOrder } from "@/lib/orders";
import { json, withUser } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = (req: Request) => withUser(req, async (u) => json(await previewOrder(u)));
