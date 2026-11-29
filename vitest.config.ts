import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "$app/server": "@sveltejs/kit/internal/server" } },
  test: {
    // CLI processes inherit this and skip the npm update check.
    env: { NO_UPDATE_NOTIFIER: "1" },
    include: [
      "packages/**/*.test.ts",
      "apps/**/*.test.ts",
      "examples/**/*.test.ts",
      "templates/**/*.test.ts",
    ],
  },
});
