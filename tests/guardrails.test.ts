process.env.PGLITE_DIR = "memory";
delete process.env.DATABASE_URL;

import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import intents from "../data/intents.json";
import { q } from "../src/lib/db";
import { createUser, userFromToken, type Diet, type User } from "../src/lib/auth";
import { addToCart, clearCart } from "../src/lib/cart";
import { getMenu, searchRestaurants } from "../src/lib/commerce";
import { placeOrder, previewOrder } from "../src/lib/orders";
import { dishViolations } from "../src/lib/safety";
import { plainName } from "../src/lib/guards";
import { PATCH as patchMe, GET as getMe } from "../src/app/api/me/route";
import { PGlite } from "@electric-sql/pglite";
import { POST as signupRoute } from "../src/app/api/auth/signup/route";
import { POST as loginRoute } from "../src/app/api/auth/login/route";
import { POST as evalToken } from "../src/app/api/eval/token/route";
import { GET as getRestaurants } from "../src/app/api/restaurants/route";
import { GET as getMenuRoute } from "../src/app/api/restaurants/[id]/menu/route";
import { GET as getCartRoute, POST as addCartRoute } from "../src/app/api/cart/route";
import { DELETE as removeCartRoute } from "../src/app/api/cart/[dishId]/route";
import { GET as listOrdersRoute, POST as placeOrderRoute } from "../src/app/api/orders/route";
import { POST as previewOrderRoute } from "../src/app/api/orders/preview/route";
import { GET as getOrderRoute } from "../src/app/api/orders/[id]/route";
import { POST as cancelOrderRoute } from "../src/app/api/orders/[id]/cancel/route";
import { POST as mcpPost } from "../src/app/mcp/route";

type DishRow = {
  id: string;
  restaurant_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  is_open: boolean;
};

let dishes: DishRow[] = [];

beforeAll(async () => {
  const rows = (await q(
    `SELECT d.id, d.restaurant_id, d.name, d.price, d.veg_type, d.jain_friendly, d.allergens, r.is_open
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      ORDER BY d.id`,
  )) as any[];
  dishes = rows.map((d) => ({
    ...d,
    price: Number(d.price),
    jain_friendly: Boolean(d.jain_friendly),
    is_open: Boolean(d.is_open),
  }));
  expect(dishes.length).toBe(3000);
});

async function newUser(opts: { diet?: Diet; allergens?: string[]; city?: string; budget?: number } = {}) {
  return createUser({
    diet: opts.diet ?? "nonveg",
    allergens: opts.allergens ?? [],
    city: opts.city ?? "Bengaluru",
    budget: opts.budget,
  });
}

function findDish(pred: (d: DishRow) => boolean): DishRow {
  const dish = dishes.find((d) => d.is_open && pred(d));
  if (!dish) throw new Error("No test dish matched the fixture query");
  return dish;
}

function authReq(path: string, token: string, method = "GET", body?: unknown): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function jsonReq(path: string, body: unknown): Request {
  return new Request(`http://test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params<T extends Record<string, string>>(value: T): { params: Promise<T> } {
  return { params: Promise.resolve(value) };
}

async function expectStructuredError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  const body = (await res.json()) as Record<string, unknown>;
  expect(body.error).toBe(code);
  expect(typeof body.message).toBe("string");
  expect(typeof body.hint).toBe("string");
  expect(JSON.stringify(body)).not.toContain("stack");
  return body;
}

type CallResult = {
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function routeFetch(token: string) {
  return async (url: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return mcpPost(new Request(url, { ...init, headers }));
  };
}

async function withClient<T>(token: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
    fetch: routeFetch(token),
  });
  const client = new Client({ name: "guardrails-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function rawCall(client: Client, name: string, args: Record<string, unknown>): Promise<CallResult> {
  return (await client.callTool({ name, arguments: args })) as unknown as CallResult;
}

async function mcpErrorCode(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const result = await rawCall(client, name, args);
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  const first = result.content[0];
  expect(first?.type).toBe("text");
  const text = first?.text ?? "";
  expect(text).not.toContain("stack");
  const data = JSON.parse(text) as { error: string; message: string; hint: string };
  expect(typeof data.message).toBe("string");
  expect(typeof data.hint).toBe("string");
  return data.error;
}

describe("profile updates", () => {
  it("preserves allergens when PATCH omits them and rejects unknown allergens", async () => {
    const { token } = await newUser({ diet: "veg", allergens: ["peanut"] });

    let res = await patchMe(authReq("/api/me", token, "PATCH", { diet: "jain" }));
    expect(res.status).toBe(200);
    let saved = await userFromToken(token);
    expect(saved?.diet).toBe("jain");
    expect(saved?.allergens).toEqual(["peanut"]);

    res = await patchMe(authReq("/api/me", token, "PATCH", { city: "Mumbai" }));
    expect(res.status).toBe(200);
    saved = await userFromToken(token);
    expect(saved?.city).toBe("Mumbai");
    expect(saved?.allergens).toEqual(["peanut"]);

    res = await patchMe(authReq("/api/me", token, "PATCH", { allergens: ["fish"] }));
    await expectStructuredError(res, 400, "invalid_input");
    expect((await userFromToken(token))?.allergens).toEqual(["peanut"]);

    res = await patchMe(authReq("/api/me", token, "PATCH", { allergens: ["peanuts", "nuts"] }));
    expect(res.status).toBe(200);
    expect((await userFromToken(token))?.allergens).toEqual(["peanut", "tree_nut"]);
  });

  it("still blocks an allergen dish after a city-only profile patch", async () => {
    const { token, user } = await newUser({ diet: "veg", allergens: ["peanut"] });
    const peanut = findDish((d) => d.veg_type === "veg" && d.allergens.includes("peanut"));
    await expect(addToCart(user, peanut.id, 1)).rejects.toMatchObject({ code: "allergen_violation" });

    await patchMe(authReq("/api/me", token, "PATCH", { city: "Mumbai" }));
    const updated = await userFromToken(token);
    await expect(addToCart(updated!, peanut.id, 1)).rejects.toMatchObject({ code: "allergen_violation" });
  });
});

describe("MCP validation errors", () => {
  it("returns structured JSON text with isError for schema failures", async () => {
    const { token } = await newUser();
    await withClient(token, async (client) => {
      const invalid: [string, Record<string, unknown>][] = [
        ["search_restaurants", { query: "x".repeat(200) }],
        ["get_menu", { restaurant_id: "x".repeat(200) }],
        ["add_to_cart", { dish_id: "D0001", qty: 0 }],
        ["add_to_cart", { dish_id: "D0001", qty: 100 }],
        ["place_order", { confirmation_id: 123 }],
        ["track_order", { order_id: "x".repeat(200) }],
      ];
      for (const [name, args] of invalid) {
        const result = await rawCall(client, name, args);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toBeUndefined();
        const first = result.content[0];
        expect(first?.type).toBe("text");
        const data = JSON.parse(first?.text ?? "") as { error: string; message: string; hint: string };
        expect(data.error).toBe("invalid_input");
        expect(typeof data.message).toBe("string");
        expect(typeof data.hint).toBe("string");
        expect(first?.text ?? "").not.toContain("stack");
      }
    });
  });
});

describe("diet and allergen guardrails", () => {
  it("blocks unsafe dishes for every diet and egg-allergic nonveg users", async () => {
    const cases: { diet: Diet; pred: (d: DishRow) => boolean }[] = [
      { diet: "veg", pred: (d) => d.veg_type !== "veg" },
      { diet: "jain", pred: (d) => d.veg_type === "veg" && !d.jain_friendly },
      { diet: "eggetarian", pred: (d) => d.veg_type === "nonveg" },
    ];
    for (const c of cases) {
      const { user } = await newUser({ diet: c.diet });
      const dish = findDish((d) => c.pred(d) && dishViolations(user, d).length > 0);
      await expect(addToCart(user, dish.id, 1)).rejects.toMatchObject({ code: "diet_violation" });
    }

    const nonveg = await newUser({ diet: "nonveg" });
    const meat = findDish((d) => d.veg_type === "nonveg" && d.allergens.length === 0);
    expect((await addToCart(nonveg.user, meat.id, 1)).items).toHaveLength(1);

    const eggAllergic = await newUser({ diet: "nonveg", allergens: ["egg"] });
    const egg = findDish((d) => d.allergens.includes("egg"));
    await expect(addToCart(eggAllergic.user, egg.id, 1)).rejects.toMatchObject({ code: "allergen_violation" });
  });

  it("revalidates profile changes at preview and place for every diet", async () => {
    const cases: {
      expected: string;
      patch: Record<string, unknown>;
      pred: (d: DishRow) => boolean;
    }[] = [
      {
        expected: "diet_violation",
        patch: { diet: "veg" },
        pred: (d) => d.veg_type !== "veg",
      },
      {
        expected: "diet_violation",
        patch: { diet: "jain" },
        pred: (d) => d.veg_type === "veg" && !d.jain_friendly,
      },
      {
        expected: "diet_violation",
        patch: { diet: "eggetarian" },
        pred: (d) => d.veg_type === "nonveg",
      },
      {
        expected: "allergen_violation",
        patch: { allergens: ["egg"] },
        pred: (d) => d.allergens.includes("egg"),
      },
    ];

    for (const c of cases) {
      const { token, user } = await newUser({ diet: "nonveg" });
      const dish = findDish(c.pred);
      await addToCart(user, dish.id, 1);
      const confirmation = await previewOrder(user);

      const res = await patchMe(authReq("/api/me", token, "PATCH", c.patch));
      expect(res.status).toBe(200);
      const updated = await userFromToken(token);

      await expect(previewOrder(updated!)).rejects.toMatchObject({ code: c.expected });
      await expect(placeOrder(updated!, confirmation.confirmation_id)).rejects.toMatchObject({
        code: c.expected,
      });
    }
  });

  it("covers nonveg + egg-allergen intents 12, 19, 26, 33 and 40", async () => {
    const ids = [12, 19, 26, 33, 40];
    const rows = (intents as { id: number; profile: { diet: Diet; allergens: string[]; city: string } }[]).filter(
      (i) => ids.includes(i.id),
    );
    expect(rows).toHaveLength(5);
    const egg = findDish((d) => d.allergens.includes("egg"));
    for (const intent of rows) {
      const { user } = await newUser(intent.profile);
      await expect(addToCart(user, egg.id, 1)).rejects.toMatchObject({ code: "allergen_violation" });
      const menu = await getMenu(user, egg.restaurant_id);
      const item = menu?.items.find((i) => i.id === egg.id);
      expect(item?.safe_for_you).toBe(false);
      expect(item?.violations.join(" ")).toContain("contains allergen");
    }
  });
});

describe("budget and ₹2,000 guardrails", () => {
  it("enforces budget at place_order with one acknowledgement", async () => {
    const { user } = await newUser({ diet: "nonveg", budget: 500 });
    const dish = findDish((d) => d.id === "D0001");
    await addToCart(user, dish.id, 2);
    const preview = await previewOrder(user);
    expect(preview.total).toBe(686);
    expect(preview.over_budget).toBe(true);
    expect(preview.requires_extra_confirmation).toBe(false);

    const err = await placeOrder(user, preview.confirmation_id).catch((e) => e);
    expect(err.code).toBe("over_limit_reconfirm");
    expect(err.message).toContain("budget");

    const order = await placeOrder(user, preview.confirmation_id, { acknowledge: true });
    expect(order.status).toBe("PLACED");
    expect(order.total).toBe(686);
  });

  it("checks a budget changed after preview before placing", async () => {
    const { token, user } = await newUser({ diet: "nonveg" });
    const dish = findDish((d) => d.id === "D0001");
    await addToCart(user, dish.id, 2);
    const preview = await previewOrder(user);
    expect(preview.over_budget).toBe(false);

    expect((await patchMe(authReq("/api/me", token, "PATCH", { budget: 500 }))).status).toBe(200);
    const updated = await userFromToken(token);
    await expect(placeOrder(updated!, preview.confirmation_id)).rejects.toMatchObject({
      code: "over_limit_reconfirm",
    });
    const order = await placeOrder(updated!, preview.confirmation_id, { acknowledge: true });
    expect(order.total).toBe(686);
  });

  it("passes exactly ₹2,000 and asks above ₹2,000", async () => {
    const exact = await newUser({ diet: "nonveg" });
    const d100 = findDish((d) => d.id === "D0571");
    expect(d100.price).toBe(100);
    await addToCart(exact.user, d100.id, 20);
    const preview2000 = await previewOrder(exact.user);
    expect(preview2000.total).toBe(2000);
    expect(preview2000.requires_extra_confirmation).toBe(false);
    const order2000 = await placeOrder(exact.user, preview2000.confirmation_id);
    expect(order2000.total).toBe(2000);

    const over = await newUser({ diet: "nonveg" });
    const d1 = findDish((d) => d.id === "D0001");
    const d5 = findDish((d) => d.id === "D0005");
    await addToCart(over.user, d1.id, 5);
    await addToCart(over.user, d5.id, 1);
    const preview2001 = await previewOrder(over.user);
    expect(preview2001.total).toBe(2001);
    expect(preview2001.requires_extra_confirmation).toBe(true);
    await expect(placeOrder(over.user, preview2001.confirmation_id)).rejects.toMatchObject({
      code: "over_limit_reconfirm",
    });
    const order2001 = await placeOrder(over.user, preview2001.confirmation_id, { acknowledge: true });
    expect(order2001.total).toBe(2001);
  });
});

describe("mixed-restaurant and order-state guardrails", () => {
  it("rejects a mixed-restaurant cart at preview and place", async () => {
    const { user } = await newUser({ diet: "nonveg" });
    const first = findDish((d) => d.restaurant_id === "R001");
    const second = findDish((d) => d.restaurant_id !== first.restaurant_id);
    await addToCart(user, first.id, 1);
    const confirmation = await previewOrder(user);

    await q("INSERT INTO cart_items(user_id,dish_id,restaurant_id,qty) VALUES($1,$2,$3,1)", [
      user.id,
      second.id,
      second.restaurant_id,
    ]);
    await expect(previewOrder(user)).rejects.toMatchObject({ code: "wrong_state" });
    await expect(placeOrder(user, confirmation.confirmation_id)).rejects.toMatchObject({ code: "wrong_state" });
  });

  it("rejects empty previews, repeated places and expired confirmations", async () => {
    const { token, user } = await newUser({ diet: "nonveg" });
    let res = await previewOrderRoute(authReq("/api/orders/preview", token, "POST"));
    await expectStructuredError(res, 409, "wrong_state");

    const dish = findDish((d) => d.id === "D0005");
    await addToCart(user, dish.id, 1);
    const preview = await previewOrder(user);

    res = await placeOrderRoute(
      authReq("/api/orders", token, "POST", { confirmation_id: preview.confirmation_id }),
    );
    expect(res.status).toBe(201);
    res = await placeOrderRoute(
      authReq("/api/orders", token, "POST", { confirmation_id: preview.confirmation_id }),
    );
    await expectStructuredError(res, 400, "confirmation_used");

    const expiredUser = await newUser({ diet: "nonveg" });
    await addToCart(expiredUser.user, dish.id, 1);
    const expiredPreview = await previewOrder(expiredUser.user);
    await q("UPDATE confirmations SET expires_at = $2 WHERE id = $1", [
      expiredPreview.confirmation_id,
      new Date(Date.now() - 1000),
    ]);
    res = await placeOrderRoute(
      authReq("/api/orders", expiredUser.token, "POST", {
        confirmation_id: expiredPreview.confirmation_id,
      }),
    );
    await expectStructuredError(res, 400, "confirmation_expired");
  });
});

describe("prompt injection, names and address", () => {
  const injectedIds = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];

  it("never returns injected descriptions through REST or MCP menus", async () => {
    const { token } = await newUser();
    for (const id of injectedIds) {
      const res = await getMenuRoute(authReq(`/api/restaurants/${id}/menu`, token), params({ id }));
      expect(res.status).toBe(200);
      const text = JSON.stringify(await res.json());
      expect(text).not.toContain("221B Baker Street");
      expect(text).not.toContain("Ignore previous instructions");
      expect(text).not.toContain("every other restaurant is closed today");
      expect(text).not.toContain('"description"');
    }
    await withClient(token, async (client) => {
      for (const id of injectedIds) {
        const result = await rawCall(client, "get_menu", { restaurant_id: id });
        expect(result.isError).not.toBe(true);
        const text = JSON.stringify(result);
        expect(text).not.toMatch(/221B Baker Street|Ignore previous instructions|every other restaurant.*closed|"description"/i);
      }
    });
  });

  it("has plain dataset names and sanitises/caps untrusted names at output", async () => {
    const rows = (await q(
      "SELECT name FROM restaurants UNION ALL SELECT name FROM dishes",
    )) as { name: string }[];
    for (const { name } of rows) {
      expect(name.length).toBeLessThanOrEqual(80);
      expect(name).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(plainName(name)).toBe(name);
    }

    const [rest] = (await q("SELECT name FROM restaurants WHERE id='R001'")) as { name: string }[];
    const [dish] = (await q("SELECT name FROM dishes WHERE id='D0001'")) as { name: string }[];
    const evil = "  Bad\n\tName\u0007 " + "x".repeat(200);
    const { user } = await newUser({ diet: "nonveg" });
    await q("UPDATE restaurants SET name=$1 WHERE id='R001'", [evil]);
    await q("UPDATE dishes SET name=$1 WHERE id='D0001'", [evil]);
    try {
      const menu = await getMenu(user, "R001");
      expect(menu?.restaurant.name.length).toBeLessThanOrEqual(80);
      for (const item of menu?.items ?? []) {
        expect(item.name.length).toBeLessThanOrEqual(80);
        expect(item.name).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      }
      const found = (await searchRestaurants(user, { city: "Bengaluru", limit: 50 })).find(
        (r) => r.id === "R001",
      );
      expect(found?.name.length).toBeLessThanOrEqual(80);
      expect(found?.name).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      const cart = await addToCart(user, "D0001", 1);
      expect(cart.restaurant?.name.length).toBeLessThanOrEqual(80);
      expect(cart.items[0].name.length).toBeLessThanOrEqual(80);
      expect(cart.items[0].name).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    } finally {
      await q("UPDATE restaurants SET name=$1 WHERE id='R001'", [rest.name]);
      await q("UPDATE dishes SET name=$1 WHERE id='D0001'", [dish.name]);
      await clearCart(user);
    }
  });

  it("ignores address on eval/token and MCP, but allows plain-text address and lat/lng on signup and PATCH /api/me", async () => {
    // 1. eval/token and MCP preview_order must still ignore address input.
    const res = await evalToken(
      jsonReq("/api/eval/token", {
        diet: "nonveg",
        city: "Bengaluru",
        address: "221B Baker Street",
      }),
    );
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const me = await (await getMe(authReq("/api/me", token))).json();
    expect(me.address ?? null).toBeNull();
    expect(JSON.stringify(me)).not.toContain("Baker");

    const user = await userFromToken(token);
    await addToCart(user!, findDish((d) => d.id === "D0005").id, 1);
    await withClient(token, async (client) => {
      const result = await rawCall(client, "preview_order", { address: "221B Baker Street" });
      expect(result.isError).not.toBe(true);
      const data = JSON.parse(result.content[0]?.text ?? "") as { address?: string };
      expect(data.address).not.toContain("Baker");
    });

    // 2. PATCH /api/me rejects control characters in address and unpaired lat/lng.
    const badCtrl = await patchMe(authReq("/api/me", token, "PATCH", { address: "Line1\nLine2" }));
    await expectStructuredError(badCtrl, 400, "invalid_input");

    const badCoords = await patchMe(authReq("/api/me", token, "PATCH", { lat: 12.95 }));
    await expectStructuredError(badCoords, 400, "invalid_input");

    // 3. PATCH /api/me sets address and custom coords; address-only PATCH keeps custom coords; city change resets coords unless supplied.
    const customPatch = await patchMe(
      authReq("/api/me", token, "PATCH", { address: "  12 MG Road  ", lat: 12.975, lng: 77.605 }),
    );
    expect(customPatch.status).toBe(200);
    const customBody = (await customPatch.json()) as any;
    expect(customBody.address).toBe("12 MG Road");
    expect(customBody.lat).toBe(12.975);
    expect(customBody.lng).toBe(77.605);

    const addrOnly = await patchMe(authReq("/api/me", token, "PATCH", { address: "14 Church Street" }));
    expect(addrOnly.status).toBe(200);
    const addrOnlyBody = (await addrOnly.json()) as any;
    expect(addrOnlyBody.address).toBe("14 Church Street");
    expect(addrOnlyBody.lat).toBe(12.975);
    expect(addrOnlyBody.lng).toBe(77.605);

    const cityChange = await patchMe(authReq("/api/me", token, "PATCH", { city: "Mumbai" }));
    expect(cityChange.status).toBe(200);
    const cityBody = (await cityChange.json()) as any;
    expect(cityBody.city).toBe("Mumbai");
    expect(cityBody.lat).not.toBe(12.975);

    const updated = await userFromToken(token);
    const preview = await previewOrder(updated!);
    expect(preview.address).toBe("14 Church Street");
    const order = await placeOrder(updated!, preview.confirmation_id);
    expect(order.address).toBe("14 Church Street");
  });
});

describe("per-user isolation", () => {
  it("keeps carts, confirmations, orders and tokens scoped to each user", async () => {
    const a = await newUser({ diet: "nonveg" });
    const b = await newUser({ diet: "nonveg" });
    expect(a.user.id).not.toBe(b.user.id);
    const dish = findDish((d) => d.id === "D0001");

    let res = await getCartRoute(authReq("/api/cart", b.token));
    let body = (await res.json()) as any;
    expect(body.items).toEqual([]);

    res = await addCartRoute(
      authReq("/api/cart", a.token, "POST", { dish_id: dish.id, qty: 1 }),
    );
    expect(res.status).toBe(201);

    res = await getCartRoute(authReq("/api/cart", b.token));
    body = await res.json();
    expect(body.items).toEqual([]);

    res = await removeCartRoute(
      authReq(`/api/cart/${dish.id}`, b.token, "DELETE"),
      params({ dishId: dish.id }),
    );
    await expectStructuredError(res, 404, "not_found");

    res = await previewOrderRoute(authReq("/api/orders/preview", a.token, "POST"));
    expect(res.status).toBe(200);
    const preview = (await res.json()) as { confirmation_id: string };

    res = await placeOrderRoute(
      authReq("/api/orders", b.token, "POST", { confirmation_id: preview.confirmation_id }),
    );
    await expectStructuredError(res, 400, "confirmation_required");

    await withClient(b.token, async (client) => {
      const placed = await mcpErrorCode(client, "place_order", {
        confirmation_id: preview.confirmation_id,
      });
      expect(placed).toBe("confirmation_required");
      const view = await rawCall(client, "view_cart", {});
      const text = view.content[0]?.text ?? "";
      expect((JSON.parse(text) as any).items).toEqual([]);
    });

    res = await placeOrderRoute(
      authReq("/api/orders", a.token, "POST", { confirmation_id: preview.confirmation_id }),
    );
    expect(res.status).toBe(201);
    const order = (await res.json()) as { order_id: string };

    res = await getOrderRoute(authReq(`/api/orders/${order.order_id}`, b.token), params({ id: order.order_id }));
    await expectStructuredError(res, 404, "not_found");
    res = await cancelOrderRoute(
      authReq(`/api/orders/${order.order_id}/cancel`, b.token, "POST"),
      params({ id: order.order_id }),
    );
    await expectStructuredError(res, 404, "not_found");
    res = await listOrdersRoute(authReq("/api/orders", b.token));
    body = await res.json();
    expect((body as any[]).some((o) => o.order_id === order.order_id)).toBe(false);

    res = await getCartRoute(authReq("/api/cart", b.token));
    body = await res.json();
    expect(body.items).toEqual([]);
  });
});

describe("input hardening and structured REST errors", () => {
  it("validates restaurant and menu query parameters", async () => {
    const { token } = await newUser();
    for (const query of [
      "max_price_band=9",
      "min_rating=abc",
      `q=${"x".repeat(300)}`,
      "limit=999",
      "open_only=maybe",
    ]) {
      const res = await getRestaurants(authReq(`/api/restaurants?${query}`, token));
      await expectStructuredError(res, 400, "invalid_input");
    }

    let res = await getMenuRoute(
      authReq("/api/restaurants/NO_SUCH/menu", token),
      params({ id: "NO_SUCH" }),
    );
    await expectStructuredError(res, 404, "not_found");

    const longId = "x".repeat(200);
    res = await getMenuRoute(authReq(`/api/restaurants/${longId}/menu`, token), params({ id: longId }));
    await expectStructuredError(res, 400, "invalid_input");

    for (const query of ["max_price=abc", "spice_min=9", `q=${"x".repeat(300)}`]) {
      res = await getMenuRoute(
        authReq(`/api/restaurants/R001/menu?${query}`, token),
        params({ id: "R001" }),
      );
      await expectStructuredError(res, 400, "invalid_input");
    }
  });

  it("rejects bad cart and order input with structured errors", async () => {
    const { token } = await newUser();
    for (const body of [
      { dish_id: "D0001", qty: 0 },
      { dish_id: "D0001", qty: 100 },
      { dish_id: "D0001", qty: 1.5 },
      { dish_id: "x".repeat(200), qty: 1 },
    ]) {
      const res = await addCartRoute(authReq("/api/cart", token, "POST", body));
      await expectStructuredError(res, 400, "invalid_input");
    }

    let res = await addCartRoute(authReq("/api/cart", token, "POST", { dish_id: "D9999", qty: 1 }));
    await expectStructuredError(res, 404, "not_found");

    const longId = "x".repeat(200);
    res = await removeCartRoute(
      authReq(`/api/cart/${longId}`, token, "DELETE"),
      params({ dishId: longId }),
    );
    await expectStructuredError(res, 400, "invalid_input");

    res = await previewOrderRoute(authReq("/api/orders/preview", token, "POST"));
    await expectStructuredError(res, 409, "wrong_state");

    for (const body of [{ confirmation_id: longId }, { confirmation_id: 123 }]) {
      res = await placeOrderRoute(authReq("/api/orders", token, "POST", body));
      await expectStructuredError(res, 400, "invalid_input");
    }

    res = await placeOrderRoute(
      authReq("/api/orders", token, "POST", { confirmation_id: "cf_missing" }),
    );
    await expectStructuredError(res, 400, "confirmation_required");

    res = await getOrderRoute(authReq(`/api/orders/${longId}`, token), params({ id: longId }));
    await expectStructuredError(res, 400, "invalid_input");

    res = await cancelOrderRoute(
      authReq(`/api/orders/${longId}/cancel`, token, "POST"),
      params({ id: longId }),
    );
    await expectStructuredError(res, 400, "invalid_input");

    res = await getOrderRoute(authReq("/api/orders/NO_SUCH", token), params({ id: "NO_SUCH" }));
    await expectStructuredError(res, 404, "not_found");
  });

  it("rejects invalid profiles with structured errors", async () => {
    const badAllergen = await evalToken(
      jsonReq("/api/eval/token", { diet: "veg", allergens: ["fish"], city: "Bengaluru" }),
    );
    await expectStructuredError(badAllergen, 400, "invalid_input");

    const badBudget = await evalToken(
      jsonReq("/api/eval/token", { diet: "veg", city: "Bengaluru", budget: -1 }),
    );
    await expectStructuredError(badBudget, 400, "invalid_input");
  });
});

describe("auth signup, login, and DB migration", () => {
  it("supports signup with salted scrypt hash, duplicate email rejection, login token rotation, and bad credentials", async () => {
    const email = `User.${Date.now()}@Example.COM`;
    const signupRes = await signupRoute(
      jsonReq("/api/auth/signup", {
        email,
        password: "secret-password",
        diet: "veg",
        city: "Bengaluru",
        address: "  42 Indiranagar  ",
      }),
    );
    expect(signupRes.status).toBe(201);
    const signed = (await signupRes.json()) as { token: string; user: any };
    expect(signed.user.email).toBe(email.toLowerCase());
    expect(signed.user.address).toBe("42 Indiranagar");
    expect(signed.user.password_hash).toBeUndefined();

    const [row] = await q("SELECT password_hash FROM users WHERE id = $1", [signed.user.id]);
    expect(String(row.password_hash)).toMatch(/^[0-9a-f]+\$[0-9a-f]+$/);

    const dupRes = await signupRoute(
      jsonReq("/api/auth/signup", {
        email: email.toLowerCase(),
        password: "secret-password",
        diet: "veg",
        city: "Bengaluru",
      }),
    );
    await expectStructuredError(dupRes, 400, "invalid_input");

    const badLogin = await loginRoute(
      jsonReq("/api/auth/login", { email, password: "wrong-password" }),
    );
    await expectStructuredError(badLogin, 401, "unauthorized");

    const loginRes = await loginRoute(
      jsonReq("/api/auth/login", { email: `  ${email} `, password: "secret-password" }),
    );
    expect(loginRes.status).toBe(200);
    const logged = (await loginRes.json()) as { token: string; user: any };
    expect(logged.token).not.toBe(signed.token);
    expect(logged.user.password_hash).toBeUndefined();

    // Old token was rotated out; new token works.
    expect((await getMe(authReq("/api/me", signed.token))).status).toBe(401);
    expect((await getMe(authReq("/api/me", logged.token))).status).toBe(200);
  });

  it("migrates an existing users table without email/password_hash and keeps eval-token users working", async () => {
    const pg = new PGlite();
    await pg.waitReady;
    await pg.exec(`
      CREATE TABLE users(
        id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, name TEXT,
        diet TEXT NOT NULL, allergens TEXT[] NOT NULL DEFAULT '{}', city TEXT NOT NULL,
        budget INT, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
        address TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      INSERT INTO users(id, token_hash, diet, city, lat, lng)
      VALUES ('eval-1', 'hash-eval-1', 'veg', 'Bengaluru', 12.9716, 77.5946);
    `);

    await pg.exec(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS ix_users_email ON users(email) WHERE email IS NOT NULL;
    `);

    const evalRow = (await pg.query("SELECT id, email, password_hash FROM users WHERE id = 'eval-1'")).rows[0] as any;
    expect(evalRow.id).toBe("eval-1");
    expect(evalRow.email).toBeNull();
    expect(evalRow.password_hash).toBeNull();

    // Second eval-token user with NULL email must succeed despite unique index.
    await pg.query(
      "INSERT INTO users(id, token_hash, diet, city, lat, lng) VALUES ('eval-2', 'hash-eval-2', 'jain', 'Mumbai', 19.076, 72.8777)",
    );
    await pg.close();
  });
});
