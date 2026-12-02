import adapter from "@sveltejs/adapter-cloudflare";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  build: { sourcemap: true },
  plugins: [
    sveltekit({
      adapter: adapter({
        config: "tools/sveltekit.wrangler.jsonc",
        platformProxy: { configPath: "wrangler.jsonc" },
      }),
      experimental: { remoteFunctions: true },
      compilerOptions: { experimental: { async: true } },
    }),
  ],
});
