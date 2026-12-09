import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc", environment: "live" },
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, DO_JURISDICTION: "none", COOLDOWN_MINUTES: "180", DAILY_CAP: "3", CARD_SEEDED_FALLBACK: "true" },
        },
      }),
    ],
    test: { include: ["tests/worker/**/*.test.ts"] },
  };
});
