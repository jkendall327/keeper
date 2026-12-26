import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { reactCompiler } from "./react-compiler.ts";
import { appMetadataDefines } from "./app-metadata.ts";

interface Lockfile {
  packages: Record<string, { version?: string; optional?: boolean }>;
}

function readPackages(path: string) {
  return (JSON.parse(readFileSync(path, "utf8")) as Lockfile).packages;
}

// In a git worktree, Node finds missing packages in the parent checkout and
// loads a second React. Stop here instead of failing hundreds of tests.
function checkInstall() {
  let installed: Lockfile["packages"] = {};
  try {
    installed = readPackages("node_modules/.package-lock.json");
  } catch {
    // Nothing is installed here.
  }
  for (const [path, { version, optional }] of Object.entries(readPackages("package-lock.json"))) {
    if (path === "" || optional === true || installed[path]?.version === version) continue;
    throw new Error(`${path} doesn't match package-lock.json. Run npm ci in this checkout.`);
  }
}
checkInstall();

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
