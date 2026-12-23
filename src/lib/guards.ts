export const MAX_ID = 80;
export const MAX_QUERY = 120;
export const MAX_CITY = 64;
export const MAX_CUISINE = 80;
export const MAX_NAME = 80;
export const MAX_BUDGET = 10_000_000;
export const MAX_ORDER_ETA = 600;

// Restaurant and dish names are untrusted text: strip invisible/control chars, collapse whitespace and cap length.
export function plainName(value: unknown, max = MAX_NAME): string {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}
