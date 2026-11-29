import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/performance/overview-probe.test.ts"],
    fileParallelism: false,
    testTimeout: 120000,
    hookTimeout: 30000,
  },
});
