import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/test/**/*.test.ts", "apps/**/test/**/*.test.ts", "tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "tests/firebase/**"],
    testTimeout: 30000,
    hookTimeout: 30000,
    // The end-to-end files start servers, daemons, CLI processes and the TypeScript compiler.
    // On a 4-core laptop, running more than two at once starved timing-sensitive tests (timeouts).
    maxWorkers: 2,
  },
});