import { ProfileIn, createUser } from "@/lib/auth";
import { json } from "@/lib/http";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const b = ProfileIn.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "invalid_profile", issues: b.error.issues }, 400);
  const { token } = await createUser(b.data);
  return json({ token });
}
