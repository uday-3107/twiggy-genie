import { ProfileIn, createUser } from "@/lib/auth";
import { json } from "@/lib/http";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const b = ProfileIn.safeParse(await req.json().catch(() => null));
  if (!b.success) {
    return json(
      {
        error: "invalid_input",
        message: "Invalid profile.",
        hint: "Check diet, city, budget and allergens.",
        issues: b.error.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      400,
    );
  }
  const { token } = await createUser(b.data);
  return json({ token });
}
