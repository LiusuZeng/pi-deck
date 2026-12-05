import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
    // These use node:test and have their own mandatory verify:ci gate.
    exclude: [
      ...configDefaults.exclude,
      "scripts/release-acceptance/**",
      "scripts/release-integration/**",
    ],
    testTimeout: 15_000,
  },
});
