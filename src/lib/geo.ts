export const CITY_CENTRE: Record<string, [number, number]> = {
  bengaluru: [12.9716, 77.5946], mumbai: [19.076, 72.8777], delhi: [28.6139, 77.209],
  hyderabad: [17.385, 78.4867], chennai: [13.0827, 80.2707], pune: [18.5204, 73.8567],
};
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export function normCity(c: string): string | null {
  const m = CITIES.find((x) => x.toLowerCase() === c.trim().toLowerCase());
  return m ?? null;
}
export function km(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const SPEED_KMPH = 25;
export function travelMinutes(distKm: number) { return Math.max(3, Math.round((distKm / SPEED_KMPH) * 60)); }
/** ETA = prep time + distance-based travel time. */
export function etaMinutes(prep: number, distKm: number) { return Math.round(prep) + travelMinutes(distKm); }
