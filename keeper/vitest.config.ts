import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // the end-to-end tests both write deployments/31337.json, so they take turns
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
