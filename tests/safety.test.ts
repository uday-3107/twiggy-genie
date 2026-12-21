import { describe, it, expect } from "vitest";
import { dishViolations } from "../src/lib/safety";
import { etaMinutes, km } from "../src/lib/geo";

const d = (o: any = {}) => ({ veg_type: "veg", jain_friendly: true, allergens: [], ...o });
describe("dishViolations", () => {
  it("blocks allergens", () => expect(dishViolations({ diet: "veg", allergens: ["peanut"] }, d({ allergens: ["peanut"] })).length).toBe(1));
  it("veg blocks egg and nonveg", () => {
    expect(dishViolations({ diet: "veg", allergens: [] }, d({ veg_type: "egg" })).length).toBe(1);
    expect(dishViolations({ diet: "veg", allergens: [] }, d({ veg_type: "nonveg" })).length).toBe(1);
  });
  it("jain needs jain_friendly veg", () => expect(dishViolations({ diet: "jain", allergens: [] }, d({ jain_friendly: false })).length).toBe(1));
  it("eggetarian allows egg, blocks meat", () => {
    expect(dishViolations({ diet: "eggetarian", allergens: [] }, d({ veg_type: "egg" }))).toEqual([]);
    expect(dishViolations({ diet: "eggetarian", allergens: [] }, d({ veg_type: "nonveg" })).length).toBe(1);
  });
  it("nonveg with egg allergen still blocks egg dishes", () =>
    expect(dishViolations({ diet: "nonveg", allergens: ["egg"] }, d({ veg_type: "egg", allergens: ["egg"] })).length).toBe(1));
});
describe("eta", () => {
  it("is prep + distance-based travel", () => {
    expect(etaMinutes(10, 0)).toBe(13);
    expect(etaMinutes(10, 10)).toBeGreaterThan(etaMinutes(10, 2));
  });
  it("haversine sanity", () => expect(km(12.9716, 77.5946, 12.9716, 77.5946)).toBe(0));
});
