import path from "node:path";
import { defineConfig } from "vitest/config";

// Route modules import "@/lib/..."; tests import routes directly, so Vitest needs the same alias.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(process.cwd(), "src") } },
  test: { environment: "node" },
});
