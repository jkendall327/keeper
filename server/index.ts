import { join } from "node:path";
import Fastify from "fastify";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { registerRoutes } from "./routes.ts";
import { createMobileServer, NOTE_BODY_LIMIT } from "./mobile.ts";
import { openLibrary } from "./library.ts";
import { MAX_IMAGE_BYTES } from "../src/db/types.ts";

const dataDir = process.env["DATA_DIR"] ?? "./data";
const portRaw = Number(process.env["PORT"] ?? "3001");
const port = Number.isNaN(portRaw) ? 3001 : portRaw;

const app = Fastify({ logger: true, bodyLimit: NOTE_BODY_LIMIT });

await app.register(fastifyMultipart, { limits: { fileSize: MAX_IMAGE_BYTES } });

const { db, media, backup, system } = await openLibrary(dataDir);

// Register API routes
const mobile = process.env["KEEPER_MOBILE_KEY_FILE"] === undefined
  ? undefined
  : await createMobileServer(
      process.env["KEEPER_MOBILE_KEY_FILE"], process.env["KEEPER_MOBILE_APK_FILE"],
      process.env["KEEPER_MOBILE_PEERS"]?.split(","),
    );
registerRoutes(app, db, media, backup, system, mobile);

// Serve built frontend
const distDir = join(import.meta.dirname, "..", "dist");
await app.register(fastifyStatic, {
  root: distDir,
  wildcard: false,
  cacheControl: false,
  setHeaders(response, path) {
    // Only the Vite assets have content hashes. Revalidate the entry point,
    // service worker and manifest so an installed app picks up new builds.
    response.setHeader("Cache-Control", path.startsWith(join(distDir, "assets") + "/")
      ? "public, max-age=31536000, immutable" : "no-cache");
  },
});

// The new tab has a smaller Vite entry and needs no client-side router.
app.get("/new-tab", (_req, reply) => reply.sendFile("new-tab.html"));
app.get("/new-tab/", (_req, reply) => reply.sendFile("new-tab.html"));

// SPA fallback: serve index.html for non-API routes
app.setNotFoundHandler(async (req, reply) => {
  if (req.url.startsWith("/api/") || req.url.startsWith("/assets/")) {
    return reply.code(404).send({ error: "Not found" });
  }
  return reply.sendFile("index.html");
});

await app.listen({ host: "127.0.0.1", port });
if (mobile !== undefined) await mobile.listen({ host: "127.0.0.1", port: 3002 });
