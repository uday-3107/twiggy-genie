import { LoginIn, login } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const b = LoginIn.safeParse(await req.json().catch(() => null));
  if (!b.success) {
    return json(
      {
        error: "invalid_input",
        message: "Invalid login details.",
        hint: "Provide a valid email and password.",
        issues: b.error.issues.map((i) => ({ path: i.path, message: i.message })),
      },
      400,
    );
  }
  try {
    return json(await login(b.data.email, b.data.password));
  } catch (err) {
    if (err instanceof AppError) return json(err.toBody(), err.status);
    console.error("Login failed", err);
    return json({ error: "server_error", message: "Something went wrong.", hint: "Try again." }, 500);
  }
}
