import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

// Topic 38: scripts/ and tests/ are linted too (they used to be ignored,
// so probe/test code rotted unchecked). Only generated/vendored output and
// the deleted .agents/ teamwork folder stay ignored (.agents is also in
// .gitignore now so it cannot be recommitted).
const eslintConfig = [
  {
    ignores: [
      ".next/**",
      ".agents/**",
      "node_modules/**",
      "next-env.d.ts",
      "data/**",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    // App code: no explicit any.
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@next/next/no-html-link-for-pages": "warn",
    },
  },
  {
    // Legacy adversarial/verify probes in scripts/ and tests/ still use
    // explicit any in places. Warn (visible, countable) rather than error
    // until those files are cleaned up; do not add new any there.
    files: ["scripts/**/*.{ts,mjs}", "tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
];

export default eslintConfig;
