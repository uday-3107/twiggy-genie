import fs from "node:fs";
import path from "node:path";

type Row = Record<string, any>;
interface Db { query(sql: string, params?: any[]): Promise<Row[]>; exec(sql: string): Promise<void>; }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, name TEXT,
  diet TEXT NOT NULL, allergens TEXT[] NOT NULL DEFAULT '{}', city TEXT NOT NULL,
  budget INT, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
  address TEXT, email TEXT, password_hash TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS restaurants(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
  description TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION, rating REAL,
  open_hours TEXT, is_open BOOLEAN NOT NULL, price_band INT);
CREATE INDEX IF NOT EXISTS ix_rest_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS dishes(
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL, jain_friendly BOOLEAN NOT NULL, spice_level INT,
  allergens TEXT[] NOT NULL DEFAULT '{}', price INT NOT NULL, prep_minutes INT NOT NULL, rating REAL);
CREATE INDEX IF NOT EXISTS ix_dish_rest ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS cart_items(
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  restaurant_id TEXT NOT NULL, qty INT NOT NULL CHECK(qty>0), PRIMARY KEY(user_id, dish_id));
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL,
  total INT NOT NULL, eta_minutes INT NOT NULL, address TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now(), cancelled_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS order_items(
  order_id TEXT NOT NULL REFERENCES orders(id), dish_id TEXT NOT NULL, name TEXT NOT NULL,
  qty INT NOT NULL, price INT NOT NULL);
CREATE TABLE IF NOT EXISTS confirmations(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), cart_hash TEXT NOT NULL,
  total INT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ix_users_email ON users(email) WHERE email IS NOT NULL;
`;

const G = globalThis as unknown as { __twiggyDb?: Promise<Db> };

async function open(): Promise<Db> {
  if (process.env.DATABASE_URL) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl: { rejectUnauthorized: false } });
    return {
      query: async (s, p) => (await pool.query(s, p)).rows,
      exec: async (s) => { await pool.query(s); },
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.PGLITE_DIR ?? path.join(process.cwd(), ".pglite");
  const pg = new PGlite(dir === "memory" ? undefined : dir);
  await pg.waitReady;
  return { query: async (s, p) => (await pg.query(s, p)).rows as Row[], exec: async (s) => { await pg.exec(s); } };
}

async function seed(db: Db) {
  const [{ n }] = await db.query("SELECT count(*)::int n FROM restaurants");
  if (n > 0) return;
  const rd = (f: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", f), "utf8"));
  const rs: Row[] = rd("restaurants.json");
  const ds: Row[] = rd("dishes.json");
  await db.query(
    `INSERT INTO restaurants SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id text,name text,city text,cuisine text,description text,lat float8,lng float8,rating real,open_hours text,is_open boolean,price_band int)`,
    [JSON.stringify(rs)]);
  const flat = ds.map((d) => ({ ...d, allergens: `{${d.allergens.join(",")}}` }));
  for (let i = 0; i < flat.length; i += 1000) {
    await db.query(
      `INSERT INTO dishes SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens::text[],price,prep_minutes,rating
       FROM jsonb_to_recordset($1::jsonb) AS x(id text,restaurant_id text,name text,veg_type text,jain_friendly boolean,spice_level int,allergens text,price int,prep_minutes int,rating real)`,
      [JSON.stringify(flat.slice(i, i + 1000))]);
  }
}

export function getDb(): Promise<Db> {
  if (!G.__twiggyDb) G.__twiggyDb = (async () => { const db = await open(); await db.exec(SCHEMA); await seed(db); return db; })();
  return G.__twiggyDb;
}
export async function q(sql: string, params: any[] = []) { return (await getDb()).query(sql, params); }
