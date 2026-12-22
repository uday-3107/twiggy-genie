import { authUser } from "@/lib/auth";
import { buildMcpServer } from "@/lib/mcp/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function unauthorized() {
  return Response.json(
    { error: "unauthorized", message: "Missing or invalid bearer token.", hint: "Get a token from /api/eval/token." },
    { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
  );
}

// Stateless servers have no standing SSE channel, so GET/DELETE are not allowed here.
function methodNotAllowed() {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
    { status: 405, headers: { Allow: "POST" } },
  );
}

// Fresh server + transport per request keeps Vercel stateless; JSON responses are complete before close.
export async function POST(req: Request) {
  const user = await authUser(req);
  if (!user) return unauthorized();

  // Responses are always JSON. The SDK still demands both Accept types, so normalise the header.
  const accept = req.headers.get("accept") ?? "";
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    req.headers.set("accept", "application/json, text/event-stream");
  }

  const server = buildMcpServer(user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(req);
  } catch (err) {
    console.error("MCP request failed", err);
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null },
      { status: 500 },
    );
  } finally {
    await server.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

export async function GET(req: Request) {
  const user = await authUser(req);
  return user ? methodNotAllowed() : unauthorized();
}

export async function DELETE(req: Request) {
  const user = await authUser(req);
  return user ? methodNotAllowed() : unauthorized();
}
