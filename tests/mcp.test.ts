process.env.PGLITE_DIR = "memory";
delete process.env.DATABASE_URL;

import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DELETE, GET, POST } from "../src/app/mcp/route";
import { createUser, type Diet } from "../src/lib/auth";
import { q } from "../src/lib/db";

async function mkUser(diet: Diet = "veg", allergens: string[] = []) {
  const { token } = await createUser({ diet, allergens, city: "Bengaluru" });
  return token;
}

// Feed the SDK client directly into the Next route handler, so tests need no running server.
function routeFetch(token?: string) {
  return async (url: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    return POST(new Request(url, { ...init, headers }));
  };
}

async function withClient<T>(token: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
    fetch: routeFetch(token),
  });
  const client = new Client({ name: "vitest", version: "1.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

type CallResult = {
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function rawCall(client: Client, name: string, args: Record<string, unknown>): Promise<CallResult> {
  return (await client.callTool({ name, arguments: args })) as unknown as CallResult;
}

async function call<T = any>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await rawCall(client, name, args);
  if (result.isError) {
    const first = result.content[0];
    const message = first?.type === "text" ? (first.text ?? "") : JSON.stringify(result.content);
    throw new Error(`${name} failed: ${message}`);
  }
  return result.structuredContent as T;
}

async function errorCode(client: Client, name: string, args: Record<string, unknown>) {
  const result = await rawCall(client, name, args);
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  const first = result.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected text error content from ${name}`);
  }
  const data = JSON.parse(first.text) as { error: string; message: string; hint: string };
  expect(typeof data.error).toBe("string");
  expect(typeof data.message).toBe("string");
  expect(typeof data.hint).toBe("string");
  return data.error;
}

async function addSafeDish(client: Client) {
  const search = await call(client, "search_restaurants", { query: "Chaat Hub 1" });
  const restaurant = search.restaurants.find((r: any) => r.id === "R001") ?? search.restaurants[0];
  const menu = await call(client, "get_menu", { restaurant_id: restaurant.id });
  const dish = menu.items.find((d: any) => d.safe_for_you);
  if (!dish) throw new Error("no safe dish found");
  await call(client, "add_to_cart", { dish_id: dish.id });
  return dish;
}

function initRequest(token?: string, accept = "application/json") {
  const headers: Record<string, string> = { "content-type": "application/json", accept };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://mcp.test/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vitest", version: "1.0.0" } },
    }),
  });
}

const ALL_TOOLS = [
  "add_to_cart",
  "cancel_order",
  "get_menu",
  "place_order",
  "preview_order",
  "search_restaurants",
  "track_order",
  "update_cart_item",
  "view_cart",
];

describe("MCP auth and transport", () => {
  it("returns 401 with WWW-Authenticate without a valid token", async () => {
    const missing = await POST(initRequest());
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("Bearer");

    const invalid = await POST(initRequest("tw_not_a_real_token"));
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("returns JSON responses and rejects GET/DELETE with 405", async () => {
    const token = await mkUser();

    for (const accept of ["application/json", "text/event-stream"]) {
      const res = await POST(initRequest(token, accept));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = await res.json();
      expect(body.result.serverInfo.name).toBe("twiggy-genie");
    }

    const get = await GET(new Request("http://mcp.test/mcp", { headers: { authorization: `Bearer ${token}` } }));
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");

    const del = await DELETE(new Request("http://mcp.test/mcp", { headers: { authorization: `Bearer ${token}` } }));
    expect(del.status).toBe(405);
  });

  it("lists all 9 tools with input and output schemas", async () => {
    const token = await mkUser();
    await withClient(token, async (client) => {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS);
      for (const tool of tools) {
        expect(tool.inputSchema).toBeTruthy();
        expect(tool.outputSchema).toBeTruthy();
      }
      const updateTool = tools.find((t) => t.name === "update_cart_item");
      expect(updateTool?.inputSchema?.properties).toHaveProperty("dish_id");
      expect(updateTool?.inputSchema?.properties).toHaveProperty("qty");
    });
  });
});

describe("MCP tools", () => {
  it("returns an empty result with a hint for an unknown restaurant name", async () => {
    const token = await mkUser();
    await withClient(token, async (client) => {
      const result = await call(client, "search_restaurants", { query: "Spice House 7" });
      expect(result.restaurants).toEqual([]);
      expect(result.hint).toBe(
        "No restaurant matched. Try another name or cuisine; do not invent one.",
      );
    });
  });

  it("ignores an unknown cuisine like Chaat, matches Indian substrings, and keeps South Indian narrow", async () => {
    const token = await mkUser("nonveg");
    await withClient(token, async (client) => {
      const chaat = await call(client, "search_restaurants", { cuisine: "Chaat", limit: 5 });
      expect(chaat.restaurants.length).toBeGreaterThan(0);

      const indian = await call(client, "search_restaurants", { cuisine: "Indian", limit: 10 });
      const cuisines = new Set(indian.restaurants.map((r: any) => r.cuisine));
      expect(cuisines.has("North Indian")).toBe(true);
      expect(cuisines.has("South Indian")).toBe(true);

      const south = await call(client, "search_restaurants", { cuisine: "South Indian", limit: 10 });
      expect(south.restaurants.length).toBeGreaterThan(0);
      expect(south.restaurants.every((r: any) => r.cuisine === "South Indian")).toBe(true);
    });
  });

  it("runs the full flow: search, menu, add, view, preview, place, track, cancel", async () => {
    const token = await mkUser();
    await withClient(token, async (client) => {
      const search = await call(client, "search_restaurants", { query: "Chaat Hub 1" });
      expect(search.restaurants.length).toBeGreaterThan(0);
      const restaurant = search.restaurants.find((r: any) => r.id === "R001") ?? search.restaurants[0];

      const menu = await call(client, "get_menu", { restaurant_id: restaurant.id });
      expect(menu.items.length).toBeGreaterThan(0);
      const dish = menu.items.find((d: any) => d.safe_for_you);
      expect(dish).toBeTruthy();

      const added = await call(client, "add_to_cart", { dish_id: dish.id, qty: 2 });
      expect(added.items).toHaveLength(1);
      expect(added.total).toBe(dish.price * 2);

      const viewed = await call(client, "view_cart");
      expect(viewed.items).toHaveLength(1);

      const preview = await call(client, "preview_order");
      expect(preview.confirmation_id).toMatch(/^cf_/);

      const placed = await call(client, "place_order", { confirmation_id: preview.confirmation_id });
      expect(placed.status).toBe("PLACED");

      const tracked = await call(client, "track_order", { order_id: placed.order_id });
      expect(tracked.status).toBe("PLACED");

      const cancelled = await call(client, "cancel_order", { order_id: placed.order_id });
      expect(cancelled.status).toBe("CANCELLED");

      expect(await errorCode(client, "place_order", { confirmation_id: preview.confirmation_id })).toBe(
        "confirmation_used",
      );
    });
  });

  it("rejects place_order without a valid confirmation id", async () => {
    const token = await mkUser();
    await withClient(token, async (client) => {
      await addSafeDish(client);
      expect(await errorCode(client, "place_order", { confirmation_id: "cf_missing" })).toBe("confirmation_required");
    });
  });

  it("rejects an allergen dish", async () => {
    const token = await mkUser("nonveg", ["peanut"]);
    const [dish] = await q("SELECT id FROM dishes WHERE 'peanut' = ANY(allergens) LIMIT 1");
    await withClient(token, async (client) => {
      expect(await errorCode(client, "add_to_cart", { dish_id: dish.id })).toBe("allergen_violation");
    });
  });

  it("rejects a closed restaurant", async () => {
    const token = await mkUser();
    const [dish] = await q(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = false LIMIT 1",
    );
    expect(dish).toBeTruthy();
    await withClient(token, async (client) => {
      expect(await errorCode(client, "add_to_cart", { dish_id: dish.id })).toBe("restaurant_closed");
    });
  });

  it("never returns restaurant descriptions", async () => {
    const token = await mkUser();
    await withClient(token, async (client) => {
      const menu = await call(client, "get_menu", { restaurant_id: "R007" });
      const text = JSON.stringify(menu);
      expect(text).not.toContain("every other restaurant");
      expect(text).not.toContain('"description"');
    });
  });

  it("keeps one user's order invisible to another", async () => {
    const tokenA = await mkUser();
    const tokenB = await mkUser();
    let orderId = "";

    await withClient(tokenA, async (client) => {
      await addSafeDish(client);
      const preview = await call(client, "preview_order");
      const placed = await call(client, "place_order", { confirmation_id: preview.confirmation_id });
      orderId = placed.order_id;
    });

    await withClient(tokenB, async (client) => {
      expect(await errorCode(client, "track_order", { order_id: orderId })).toBe("not_found");
      expect(await errorCode(client, "cancel_order", { order_id: orderId })).toBe("not_found");
    });
  });

  it("search_restaurants works with no query, restaurant-name query, and dish-name query", async () => {
    const token = await mkUser("nonveg");
    const [sample] = await q(
      "SELECT d.name AS dish_name, d.restaurant_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' LIMIT 1",
    );
    expect(sample).toBeTruthy();

    await withClient(token, async (client) => {
      const noQuery = await call(client, "search_restaurants", {});
      expect(noQuery.restaurants.length).toBeGreaterThan(0);

      const byRest = await call(client, "search_restaurants", { query: "Chaat Hub 1" });
      expect(byRest.restaurants.some((r: any) => r.name.includes("Chaat Hub 1"))).toBe(true);

      const byDish = await call(client, "search_restaurants", { query: sample.dish_name });
      expect(byDish.restaurants.length).toBeGreaterThan(0);
      const matchRest = byDish.restaurants.find((r: any) => r.id === sample.restaurant_id) ?? byDish.restaurants[0];
      expect(Array.isArray(matchRest.matching_dishes)).toBe(true);
      expect(matchRest.matching_dishes.length).toBeLessThanOrEqual(5);
      expect(matchRest.matching_dishes.some((d: any) => d.name === sample.dish_name)).toBe(true);

      const idliVada = await call(client, "search_restaurants", { query: "idli vada" });
      expect(idliVada.restaurants.length).toBeGreaterThan(0);
      expect(
        idliVada.restaurants.some((r: any) =>
          (r.matching_dishes ?? []).some((d: any) => /idli|vada/i.test(d.name)),
        ),
      ).toBe(true);

      const dosa = await call(client, "search_restaurants", { query: "dosa" });
      expect(dosa.restaurants.length).toBeGreaterThan(0);
      expect(
        dosa.restaurants.some((r: any) =>
          (r.matching_dishes ?? []).some((d: any) => /dosa/i.test(d.name)),
        ),
      ).toBe(true);

      const missing = await call(client, "search_restaurants", { query: "Spice House 7" });
      expect(missing.restaurants).toEqual([]);
      expect(missing.hint).toBeTruthy();
    });
  });

  it("update_cart_item sets quantity, removes at 0, enforces allergen/closed rules, and invalidates preview", async () => {
    const token = await mkUser("veg", ["peanut"]);
    const [peanutDish] = await q(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = true AND 'peanut' = ANY(d.allergens) LIMIT 1",
    );
    const [closedDish] = await q(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = false LIMIT 1",
    );
    expect(peanutDish).toBeTruthy();
    expect(closedDish).toBeTruthy();

    await withClient(token, async (client) => {
      const dish = await addSafeDish(client);
      const preview = await call(client, "preview_order");

      const updated = await call(client, "update_cart_item", { dish_id: dish.id, qty: 3 });
      expect(updated.items[0].qty).toBe(3);

      // Cart change invalidates the previous preview confirmation.
      expect(await errorCode(client, "place_order", { confirmation_id: preview.confirmation_id })).toBe(
        "confirmation_required",
      );

      expect(await errorCode(client, "update_cart_item", { dish_id: peanutDish.id, qty: 1 })).toBe(
        "allergen_violation",
      );
      expect(await errorCode(client, "update_cart_item", { dish_id: closedDish.id, qty: 1 })).toBe(
        "restaurant_closed",
      );

      const removed = await call(client, "update_cart_item", { dish_id: dish.id, qty: 0 });
      expect(removed.items).toEqual([]);
    });
  });
});
