import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    // Integration tests need a running local Supabase: npm run test:integration.
    exclude: ["node_modules", ".next", "tests/integration/**"],
  },
});
