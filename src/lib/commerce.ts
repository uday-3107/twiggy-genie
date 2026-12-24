import { q } from "./db";
import type { User } from "./auth";
import { km, etaMinutes } from "./geo";
import { dishViolations, safeSql } from "./safety";
import { MAX_CITY, MAX_CUISINE, MAX_NAME, plainName } from "./guards";

export interface SearchFilters {
  city?: string; cuisine?: string; query?: string; dish?: string; max_price_band?: number; min_rating?: number;
  open_only?: boolean; max_eta_minutes?: number; safe_only?: boolean; limit?: number;
}

const SEARCH_STOPWORDS = new Set(["and", "the", "a", "some", "please"]);

export function extractDishTerms(query: string): string[] {
  const raw = query
    .split(/[\s,]+|\band\b/i)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0 && !SEARCH_STOPWORDS.has(s) && !/^\d+$/.test(s));
  return [...new Set(raw)];
}

export async function searchRestaurants(u: User, f: SearchFilters = {}) {
  const p: any[] = [u.diet, u.allergens];
  const w: string[] = [];
  const add = (v: any) => (p.push(v), `$${p.length}`);
  w.push(`r.city ILIKE ${add(f.city ?? u.city)}`);
  const cuisine = f.cuisine?.trim();
  if (cuisine) {
    // Ignore a cuisine filter (like "Chaat" from the name "Chaat Hub 1") unless it
    // matches a real cuisine in the data. This prevents a false empty result.
    const cuisineRows = (await q("SELECT DISTINCT cuisine FROM restaurants")) as {
      cuisine: string | null;
    }[];
    const needle = cuisine.toLowerCase();
    const isKnownCuisine = cuisineRows.some((row) =>
      String(row.cuisine ?? "").toLowerCase().includes(needle),
    );
    if (isKnownCuisine) w.push(`r.cuisine ILIKE ${add(`%${cuisine}%`)}`);
  }

  const dishTerms = f.query ? extractDishTerms(f.query) : [];
  const termParams = dishTerms.map((term) => add(`%${term}%`));

  if (f.query) {
    const full = add(`%${f.query}%`);
    const dishCond =
      termParams.length > 0
        ? ` OR EXISTS(SELECT 1 FROM dishes dq WHERE dq.restaurant_id=r.id AND (${termParams.map((tp) => `dq.name ILIKE ${tp}`).join(" OR ")}))`
        : "";
    // Match restaurant name/cuisine with the whole query phrase; match dish names on any non-stopword term.
    w.push(`(r.name ILIKE ${full} OR r.cuisine ILIKE ${full}${dishCond})`);
  }
  if (f.dish) { const x = add(`%${f.dish}%`); w.push(`EXISTS(SELECT 1 FROM dishes dq WHERE dq.restaurant_id=r.id AND dq.name ILIKE ${x} AND ${safeSql("dq", "$1", "$2")}))`); }
  if (f.max_price_band) w.push(`r.price_band <= ${add(f.max_price_band)}`);
  if (f.min_rating) w.push(`r.rating >= ${add(f.min_rating)}`);
  if (f.open_only) w.push("r.is_open");
  const safe = f.safe_only !== false;

  const matchScoreSql =
    termParams.length > 0
      ? termParams
          .map((tp) => `(CASE WHEN EXISTS(SELECT 1 FROM dishes dm WHERE dm.restaurant_id=r.id AND dm.name ILIKE ${tp}) THEN 1 ELSE 0 END)`)
          .join(" + ")
      : "0";
  const dishFilterSql =
    termParams.length > 0
      ? ` AND (${termParams.map((tp) => `m.name ILIKE ${tp}`).join(" OR ")})`
      : f.dish
        ? ` AND m.name ILIKE ${add(`%${f.dish}%`)}`
        : "";

  const rows = await q(
    `SELECT r.*, avg(d.prep_minutes) AS avg_prep,
       count(*) FILTER (WHERE ${safeSql("d", "$1", "$2")})::int AS safe_dishes,
       (${matchScoreSql})::int AS match_score,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object(
           'id', m.id, 'name', m.name, 'price', m.price,
           'veg_type', m.veg_type, 'jain_friendly', m.jain_friendly, 'allergens', m.allergens
         ))
         FROM (
           SELECT m.id, m.name, m.price, m.veg_type, m.jain_friendly, m.allergens
           FROM dishes m
           WHERE m.restaurant_id = r.id AND ${safeSql("m", "$1", "$2")}${dishFilterSql}
           ORDER BY m.id
           LIMIT 5
         ) m
       ), '[]'::jsonb) AS _matching_dishes
     FROM restaurants r JOIN dishes d ON d.restaurant_id=r.id
     WHERE ${w.join(" AND ")} GROUP BY r.id ORDER BY match_score DESC, r.rating DESC, r.id`, p);
  const out = rows
    .filter((r) => !safe || r.safe_dishes > 0)
    .map((r) => {
      const dist = km(u.lat, u.lng, r.lat, r.lng);
      const matches: any[] = [];
      for (const d of r._matching_dishes ?? []) {
        if (matches.length >= 5) break;
        const violations = dishViolations(u, d as any);
        matches.push({
          id: d.id,
          name: plainName(d.name),
          price: d.price,
          safe_for_you: violations.length === 0,
        });
      }
      return { id: r.id, name: plainName(r.name), city: plainName(r.city, MAX_CITY), cuisine: plainName(r.cuisine, MAX_CUISINE), rating: r.rating, price_band: r.price_band,
        is_open: r.is_open, open_hours: r.open_hours == null ? null : plainName(r.open_hours, MAX_NAME), distance_km: +dist.toFixed(1),
        eta_minutes: etaMinutes(Number(r.avg_prep), dist), safe_dishes_for_you: r.safe_dishes, matching_dishes: matches };
    })
    .filter((r) => !f.max_eta_minutes || r.eta_minutes <= f.max_eta_minutes);
  return out.slice(0, Math.min(f.limit ?? 20, 50));
}

export interface MenuFilters { max_price?: number; spice_min?: number; query?: string; safe_only?: boolean; }

export async function getMenu(u: User, restaurantId: string, f: MenuFilters = {}) {
  const [r] = await q("SELECT * FROM restaurants WHERE id=$1", [restaurantId]);
  if (!r) return null;
  const dishes = await q("SELECT * FROM dishes WHERE restaurant_id=$1 ORDER BY id", [restaurantId]);
  const dist = km(u.lat, u.lng, r.lat, r.lng);
  let items = dishes.map((d) => {
    const violations = dishViolations(u, d as any);
    return { id: d.id, name: plainName(d.name), veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level,
      allergens: d.allergens, price: d.price, prep_minutes: d.prep_minutes, rating: d.rating,
      eta_minutes: etaMinutes(d.prep_minutes, dist), safe_for_you: violations.length === 0, violations };
  });
  if (f.max_price) items = items.filter((d) => d.price <= f.max_price!);
  if (f.spice_min) items = items.filter((d) => (d.spice_level ?? 0) >= f.spice_min!);
  if (f.query) {
    const query = f.query.toLowerCase();
    const rawById = new Map(dishes.map((d) => [d.id, String(d.name ?? "").toLowerCase()]));
    items = items.filter((d) => (rawById.get(d.id) ?? d.name.toLowerCase()).includes(query));
  }
  if (f.safe_only) items = items.filter((d) => d.safe_for_you);
  // description is untrusted data and is deliberately never returned.
  return { restaurant: { id: r.id, name: plainName(r.name), city: plainName(r.city, MAX_CITY), cuisine: plainName(r.cuisine, MAX_CUISINE), rating: r.rating, is_open: r.is_open,
    open_hours: r.open_hours == null ? null : plainName(r.open_hours, MAX_NAME), price_band: r.price_band, distance_km: +dist.toFixed(1) }, items };
}
