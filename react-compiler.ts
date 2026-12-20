import { hash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import type { TransformResult } from "rolldown";

// Only Babel's per-module transform is reusable. Vite still resolves imports,
// injects the current revision and bundles all entry points on every build.
export async function reactCompiler(mode: "serve" | "build" | "test") {
  const plugin = await babel({ presets: [reactCompilerPreset()] });
  const hook = plugin.transform;
  if (mode === "serve" || typeof hook !== "object") return plugin;

  const directory = join("node_modules/.tmp/keeper-react", mode);
  await mkdir(directory, { recursive: true });
  const inputs = await Promise.all(
    ["package-lock.json", "react-compiler.ts"].map((file) => readFile(file, "utf8")),
  );
  const compiler = hash("sha256", JSON.stringify([
    ...inputs, process.version, process.env["NODE_ENV"], process.env["BABEL_ENV"],
  ]));

  const transform = hook.handler;
  hook.handler = async function (code, id, options) {
    const file = join(directory, hash("sha256", id));
    const key = hash("sha256", JSON.stringify([compiler, id, options.moduleType, code]));
    try {
      const cached = JSON.parse(await readFile(file, "utf8")) as { key: string; result: TransformResult };
      if (cached.key === key) return cached.result;
    } catch {
      // Missing or unreadable entries are rebuilt below.
    }

    const result = await transform.call(this, code, id, options);
    if (result != null) {
      // Keep one entry per module. Readers never see a partial write.
      const temporary = file + "." + randomUUID();
      await writeFile(temporary, JSON.stringify({ key, result }));
      await rename(temporary, file);
    }
    return result;
  };
  return plugin;
}
