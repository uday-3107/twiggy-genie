import { authUser } from "./auth";
import { AppError } from "./errors";

export const json = (d: unknown, status = 200) => Response.json(d, { status });

// Every route gets the same error shape. AppError is safe to show; anything else is hidden.
export async function withUser(
  req: Request,
  fn: (u: NonNullable<Awaited<ReturnType<typeof authUser>>>) => Promise<Response>,
) {
  const u = await authUser(req);
  if (!u) {
    return json({ error: "unauthorized", message: "Missing or invalid bearer token.", hint: "Get a token from /api/eval/token." }, 401);
  }
  try {
    return await fn(u);
  } catch (e) {
    if (e instanceof AppError) return json(e.toBody(), e.status);
    console.error(e);
    return json({ error: "server_error", message: "Something went wrong.", hint: "Try again." }, 500);
  }
}
