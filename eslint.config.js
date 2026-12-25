import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  js.configs.recommended,
  {
    files: ["public/**/*.js"],
    languageOptions: { globals: Object.fromEntries(["window", "document", "localStorage", "location", "fetch", "confirm", "setTimeout", "clearTimeout", "EventSource", "FormData", "URLSearchParams", "h"].map((n) => [n, "readonly"])) },
  },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "no-console": "error", // all output goes through the redacting logger
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["test/**/*.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
