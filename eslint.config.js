import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/*.tsbuildinfo", "apps/dashboard/.next/**", "apps/dashboard/out/**", "apps/dashboard/next-env.d.ts", "release/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
    },
  },
  { files: ["**/*.js", "**/*.mjs", "vitest.config.ts", "vitest.firebase.config.ts"], ...tseslint.configs.disableTypeChecked },
  {
    files: ["integrations/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: { globals: { process: "readonly", Buffer: "readonly", fetch: "readonly", AbortSignal: "readonly", URLSearchParams: "readonly", URL: "readonly", console: "readonly", setTimeout: "readonly" } },
  },
  {
    // Code inside page.evaluate() runs in the browser.
    files: ["scripts/dashboard-preview.mjs"],
    languageOptions: { globals: { window: "readonly", document: "readonly" } },
  },
  {
    // Test code reads untyped JSON from HTTP responses; explicit `any` stays forbidden.
    files: ["tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
    },
  },
);