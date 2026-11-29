import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.data/**"],
    testTimeout: 30_000,
  },
  lint: {
    plugins: ["typescript"],
    rules: {
      "no-console": "off",
    },
    overrides: [
      {
        files: ["apps/web/**"],
        env: { browser: true },
      },
      {
        files: ["packages/server/**", "packages/worker/**", "scripts/**"],
        env: { node: true },
      },
    ],
  },
  fmt: {
    ignorePatterns: ["pnpm-lock.yaml", "dist", ".data", ".celld"],
  },
});
