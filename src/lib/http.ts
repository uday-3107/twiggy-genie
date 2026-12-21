import { authUser } from "./auth";
export const json = (d: unknown, status = 200) => Response.json(d, { status });
export async function withUser(req: Request, fn: (u: NonNullable<Awaited<ReturnType<typeof authUser>>>) => Promise<Response>) {
  const u = await authUser(req);
  if (!u) return json({ error: "unauthorized", message: "Missing or invalid bearer token" }, 401);
  try { return await fn(u); } catch (e: any) { return json({ error: "server_error", message: String(e?.message ?? e) }, 500); }
}
