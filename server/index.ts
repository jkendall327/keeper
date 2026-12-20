import { join } from "node:path";
import { mkdirSync } from "node:fs";
import Fastify from "fastify";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { createSqliteAdapter } from "./sqlite-adapter.ts";
import { bufferToArrayBuffer, createMediaHandler } from "./media-handler.ts";
import { registerRoutes } from "./routes.ts";
import { createKeeperDB } from "../src/db/db-impl.ts";
import { createMobileServer } from "./mobile.ts";
import { formatSqliteTimestamp } from "../src/db/timestamps.ts";
import { randomUUID } from "node:crypto";
import { createBackupService } from "./backup-service.ts";
import { createSystemStatusService } from "./system-status.ts";

const dataDir = process.env["DATA_DIR"] ?? "./data";
const portRaw = Number(process.env["PORT"] ?? "3001");
const port = Number.isNaN(portRaw) ? 3001 : portRaw;

// Ensure data directory exists before opening database
mkdirSync(dataDir, { recursive: true });

const app = Fastify({ logger: true });

await app.register(fastifyMultipart, { limits: { fileSize: 50 * 1024 * 1024 } });

// Initialize database
const databasePath = join(dataDir, "keeper.sqlite3");
const adapter = createSqliteAdapter(databasePath);
const keeperDb = createKeeperDB({
  db: adapter,
  generateId: () => randomUUID(),
  now: () => formatSqliteTimestamp(),
});

// Set up filesystem-backed media, overriding the base DB stubs
const mediaDir = join(dataDir, "media");
const backupDir = join(dataDir, "backups");
const origDeleteNote = keeperDb.deleteNote.bind(keeperDb);
const origDeleteNotes = keeperDb.deleteNotes.bind(keeperDb);
const media = await createMediaHandler(mediaDir, adapter, origDeleteNote, origDeleteNotes);
const backup = createBackupService({
  dataDir,
  mediaDir,
  db: adapter,
});
const system = createSystemStatusService({
  dataDir,
  mediaDir,
  backupDir,
  databasePath,
  db: adapter,
});
await system.runStartupChecks();

keeperDb.storeMedia = media.storeMedia.bind(media);
keeperDb.deleteMedia = media.deleteMedia.bind(media);
keeperDb.deleteNote = media.deleteNoteWithMedia.bind(media);
keeperDb.deleteNotes = media.deleteNotesWithMedia.bind(media);
keeperDb.getMedia = async (id: string) => {
  const result = await media.serveMedia(id);
  if (result === null) return null;
  return bufferToArrayBuffer(result.buffer);
};

// Register API routes
const mobile = process.env["KEEPER_MOBILE_KEY_FILE"] === undefined
  ? undefined
  : await createMobileServer(
      process.env["KEEPER_MOBILE_KEY_FILE"], process.env["KEEPER_MOBILE_APK_FILE"],
      process.env["KEEPER_MOBILE_PEERS"]?.split(","),
    );
registerRoutes(app, keeperDb, media, backup, system, mobile);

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
