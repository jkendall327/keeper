import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { reactCompiler } from "./react-compiler.ts";
import { appMetadataDefines } from "./app-metadata.ts";

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  define: appMetadataDefines(),
  build: {
    rolldownOptions: {
      input: ["index.html", "new-tab.html"],
      checks: {
        pluginTimings: false,
      },
    },
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: [".ts.net"],
    proxy: {
      "/api": "http://localhost:3001",
    },
  },
  plugins: [
    react(),
    reactCompiler(command) as PluginOption,
  ],
}));
