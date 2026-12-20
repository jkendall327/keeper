import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { reactCompiler } from "./react-compiler.ts";
import { appMetadataDefines } from "./app-metadata.ts";

export default defineConfig({
  define: appMetadataDefines(),
  plugins: [
    react(),
    reactCompiler("test"),
  ],
  test: {
    maxWorkers: Math.min(8, availableParallelism()),
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["{server,src/db}/**/__tests__/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        extends: true,
        test: {
          name: "web",
          include: ["src/**/__tests__/**/*.test.{ts,tsx}"],
          exclude: ["src/db/**/__tests__/**/*.test.ts"],
          environment: "happy-dom",
          setupFiles: ["./src/__tests__/setup.ts"],
        },
      },
    ],
    testTimeout: 15000,
    sequence: {
      concurrent: false,
    },
  },
});
