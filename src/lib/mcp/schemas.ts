import { z } from "zod";

// Inputs are deliberately small: the model sends ids and filters, never a user id.
export const SearchIn = z.object({
  query: z.string().min(1).optional().describe("Restaurant name, cuisine or dish name to match"),
  city: z.string().min(1).optional().describe("City; defaults to the user's city"),
  cuisine: z.string().min(1).optional(),
  open_only: z.boolean().optional(),
  max_price_band: z.number().int().min(1).max(4).optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(10).optional().describe("Defaults to 5, max 10"),
});

export const MenuIn = z.object({
  restaurant_id: z.string().min(1),
  max_price: z.number().int().positive().optional(),
  spice_min: z.number().int().min(0).max(5).optional(),
  query: z.string().min(1).optional(),
  safe_only: z.boolean().optional(),
});

export const AddIn = z.object({
  dish_id: z.string().min(1),
  qty: z.number().int().min(1).max(99).default(1),
});

export const EmptyIn = z.object({});

export const PlaceIn = z.object({
  confirmation_id: z.string().min(1),
  acknowledge: z.boolean().optional().default(false),
});

export const OrderIdIn = z.object({ order_id: z.string().min(1) });

const RestaurantCard = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number().nullable(),
  price_band: z.number().nullable(),
  is_open: z.boolean(),
  distance_km: z.number(),
  eta_minutes: z.number(),
  safe_dishes_for_you: z.number(),
});

const MenuRestaurant = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number().nullable(),
  is_open: z.boolean(),
  open_hours: z.string().nullable(),
  price_band: z.number().nullable(),
  distance_km: z.number(),
});

const Dish = z.object({
  id: z.string(),
  name: z.string(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number().nullable(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number().nullable(),
  eta_minutes: z.number(),
  safe_for_you: z.boolean(),
  violations: z.array(z.string()),
});

const CartItem = z.object({
  dish_id: z.string(),
  name: z.string(),
  qty: z.number(),
  price: z.number(),
  line_total: z.number(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  allergens: z.array(z.string()),
  safe_for_you: z.boolean(),
  violations: z.array(z.string()),
});

const CartRestaurant = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  is_open: z.boolean(),
  distance_km: z.number(),
});

export const CartOut = z.object({
  restaurant: CartRestaurant.nullable(),
  items: z.array(CartItem),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  has_violations: z.boolean(),
});

export const PreviewOut = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  ttl_seconds: z.number(),
  restaurant: CartRestaurant,
  items: z.array(CartItem),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  address: z.string(),
  requires_extra_confirmation: z.boolean(),
  over_budget: z.boolean(),
});

const OrderStatus = z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]);

export const OrderOut = z.object({
  order_id: z.string(),
  status: OrderStatus,
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(
    z.object({
      dish_id: z.string(),
      name: z.string(),
      qty: z.number(),
      price: z.number(),
      line_total: z.number(),
    }),
  ),
  total: z.number(),
  eta_minutes: z.number(),
  placed_at: z.string(),
  minutes_elapsed: z.number(),
  minutes_remaining: z.number(),
  address: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  timeline: z.array(z.object({ status: OrderStatus, at_minutes: z.number() })),
});

export const SearchOut = z.object({
  restaurants: z.array(RestaurantCard),
  hint: z.string().optional(),
});

export const MenuOut = z.object({
  restaurant: MenuRestaurant,
  items: z.array(Dish),
});
