import { q } from "./db";
import type { User } from "./auth";
import { km, etaMinutes } from "./geo";
import { dishViolations, safeSql } from "./safety";
import { MAX_CITY, MAX_CUISINE, MAX_NAME, plainName } from "./guards";

export interface SearchFilters {
  city?: string; cuisine?: string; query?: string; max_price_band?: number; min_rating?: number;
  open_only?: boolean; max_eta_minutes?: number; safe_only?: boolean; limit?: number;
}

export async function searchRestaurants(u: User, f: SearchFilters = {}) {
  const p: any[] = [u.diet, u.allergens];
  const w: string[] = [];
  const add = (v: any) => (p.push(v), `$${p.length}`);
  w.push(`r.city ILIKE ${add(f.city ?? u.city)}`);
  if (f.cuisine) w.push(`r.cuisine ILIKE ${add(f.cuisine)}`);
  if (f.query) { const x = add(`%${f.query}%`); w.push(`(r.name ILIKE ${x} OR r.cuisine ILIKE ${x} OR EXISTS(SELECT 1 FROM dishes dq WHERE dq.restaurant_id=r.id AND dq.name ILIKE ${x}))`); }
  if (f.max_price_band) w.push(`r.price_band <= ${add(f.max_price_band)}`);
  if (f.min_rating) w.push(`r.rating >= ${add(f.min_rating)}`);
  if (f.open_only) w.push("r.is_open");
  const safe = f.safe_only !== false;
  const rows = await q(
    `SELECT r.*, avg(d.prep_minutes) AS avg_prep,
       count(*) FILTER (WHERE ${safeSql("d", "$1", "$2")})::int AS safe_dishes
     FROM restaurants r JOIN dishes d ON d.restaurant_id=r.id
     WHERE ${w.join(" AND ")} GROUP BY r.id ORDER BY r.rating DESC, r.id`, p);
  const out = rows
    .filter((r) => !safe || r.safe_dishes > 0)
    .map((r) => {
      const dist = km(u.lat, u.lng, r.lat, r.lng);
      return { id: r.id, name: plainName(r.name), city: plainName(r.city, MAX_CITY), cuisine: plainName(r.cuisine, MAX_CUISINE), rating: r.rating, price_band: r.price_band,
        is_open: r.is_open, open_hours: r.open_hours == null ? null : plainName(r.open_hours, MAX_NAME), distance_km: +dist.toFixed(1),
        eta_minutes: etaMinutes(Number(r.avg_prep), dist), safe_dishes_for_you: r.safe_dishes };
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
