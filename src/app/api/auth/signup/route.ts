import { SignupIn, signup } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const b = SignupIn.safeParse(await req.json().catch(() => null));
  if (!b.success) {
    return json(
      {
        error: "invalid_input",
        message: "Invalid signup details.",
        hint: "Provide a valid email, password (min 8 chars), diet, city and optional address.",
        issues: b.error.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      400,
    );
  }
  try {
    return json(await signup(b.data), 201);
  } catch (err) {
    if (err instanceof AppError) return json(err.toBody(), err.status);
    console.error("Signup failed", err);
    return json({ error: "server_error", message: "Something went wrong.", hint: "Try again." }, 500);
  }
}
