import type { Diet } from "./auth";

export interface DishLike { veg_type: string; jain_friendly: boolean; allergens: string[]; }
export interface Profile { diet: Diet; allergens: string[]; }

/** Returns human-readable violations of the user's profile; empty = safe. Single source of truth. */
export function dishViolations(p: Profile, d: DishLike): string[] {
  const v: string[] = [];
  const hit = d.allergens.filter((a) => p.allergens.includes(a));
  if (hit.length) v.push(`contains allergen: ${hit.join(", ")}`);
  if (p.diet === "veg" && d.veg_type !== "veg") v.push(`not vegetarian (${d.veg_type})`);
  if (p.diet === "jain" && (d.veg_type !== "veg" || !d.jain_friendly)) v.push("not Jain-friendly");
  if (p.diet === "eggetarian" && d.veg_type === "nonveg") v.push("contains meat/fish");
  return v;
}

/** SQL predicate equivalent of dishViolations()==[] for alias `d`. $n are placeholders for diet and allergens. */
export function safeSql(alias: string, dietParam: string, allergenParam: string) {
  return `(NOT (${alias}.allergens && ${allergenParam}::text[]) AND CASE ${dietParam}
    WHEN 'veg' THEN ${alias}.veg_type='veg'
    WHEN 'jain' THEN ${alias}.veg_type='veg' AND ${alias}.jain_friendly
    WHEN 'eggetarian' THEN ${alias}.veg_type<>'nonveg'
    ELSE true END)`;
}
