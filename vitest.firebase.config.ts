import { defineConfig } from "vitest/config";

// Runs only under `firebase emulators:exec` (see npm run test:firebase).
export default defineConfig({
  test: {
    include: ["tests/firebase/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 90000,
    hookTimeout: 120000,
  },
});