import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, toNoteId, type KeeperDB, type MobileState } from "../src/db/types.ts";
import type { MediaHandler, StagedMedia } from "./media-handler.ts";

// Both listeners accept the same notes. Anything the phone can save must stay editable on the desktop.
export const NOTE_BODY_LIMIT = 4 * 1024 * 1024;

// Tailscale Serve points only here. Never proxy the admin, backups or desktop APIs.
export async function createMobileServer(keyFile: string, apkFile?: string, allowedPeers: string[] = []) {
  const secret = (await readFile(keyFile, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{22,128}$/.test(secret)) throw new Error("Invalid mobile key file");
  const expected = Buffer.from(`Bearer ${secret}`);
  const app = Fastify({ bodyLimit: NOTE_BODY_LIMIT });
  app.addHook("onRequest", async (req, reply) => {
    // Only trust Serve on the loopback listener. It replaces this header with the peer IP.
    const source = req.headers["x-forwarded-for"];
    if (allowedPeers.length > 0 && (typeof source !== "string" || !allowedPeers.includes(source))) {
      return reply.code(403).send({ error: "Device not allowed" });
    }
    if (apkFile !== undefined && req.routeOptions.url === "/keeper.apk" &&
        (req.method === "GET" || req.method === "HEAD")) return;
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return reply.code(401).send({ error: "Pairing required" });
    }
  });
  // The signed installer contains no credentials. All note endpoints require the key.
  if (apkFile !== undefined) {
    // Only paired clients can discover releases. Read on demand so publishing
    // an APK doesn't require restarting Keeper or transferring it on every sync.
    app.get("/api/mobile/update", async (_req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return await reply.type("application/json").send(await readFile(apkFile + ".json", "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return reply.code(204).send();
        throw error;
      }
    });
    app.get("/keeper.apk", async (_req, reply) => {
      const apk = await readFile(apkFile);
      return reply.type("application/vnd.android.package-archive")
        .header("Content-Disposition", 'attachment; filename="keeper.apk"')
        .header("Cache-Control", "no-store").send(apk);
    });
  }
  await app.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES, files: 12, fields: 1 } });
  return app;
}

function validTags(tags: unknown): tags is string[] {
  return Array.isArray(tags) && tags.length <= 512 &&
    tags.every(name => typeof name === "string" && name.trim() !== "" && name.length <= 512);
}

function validState(value: unknown): value is MobileState {
  if (typeof value !== "object" || value === null) return false;
  const note = value as Partial<MobileState>;
  return typeof note.id === "string" && typeof note.body === "string" && typeof note.title === "string" &&
    typeof note.archived === "boolean" && typeof note.trashed === "boolean" && typeof note.pinned === "boolean" &&
    typeof note.revision === "number" && Number.isSafeInteger(note.revision) && note.revision >= 0 && validTags(note.tags);
}

export function registerMobileRoutes(app: FastifyInstance, db: KeeperDB, media: MediaHandler, saved: (body: string) => void) {
  app.get<{ Querystring: { version?: string } }>("/api/mobile/notes", async (req, reply) => {
    // Older clients must never display trashed notes as inbox items.
    const modern = req.query.version === "2";
    const tags = modern ? await db.getAllTags() : [];
    const snapshot = JSON.stringify(modern ? {
      version: 2, notes: await db.getMobileNotes(true),
      tags: tags.map(tag => tag.name),
      tagIcons: Object.fromEntries(tags.filter(tag => tag.icon !== null).map(tag => [tag.name, tag.icon])),
      sight: (await db.getInSight()).map(note => ({ id: note.id, expires: note.expiresAt })),
    } : { version: 1, notes: await db.getMobileNotes() });
    const etag = `"${createHash("sha256").update(snapshot).digest("hex")}"`;
    reply.header("ETag", etag).header("Cache-Control", "private, no-cache");
    if (req.headers["if-none-match"] === etag) return reply.code(304).send();
    return reply.type("application/json").send(snapshot);
  });

  app.put<{ Params: { operation: string }; Body: { base?: unknown; next?: unknown } | null }>(
    "/api/mobile/edits/:operation", async (req, reply) => {
      const { base, next } = req.body ?? {};
      if (!/^[0-9a-f-]{36}$/.test(req.params.operation) || !validState(base) || !validState(next) ||
          base.id !== next.id || (base.body !== next.body && next.body.trim() === "")) {
        return reply.code(400).send({ error: "Invalid edit" });
      }
      const fingerprint = createHash("sha256").update(JSON.stringify([base, next])).digest("hex");
      const result = await db.applyMobileEdit(req.params.operation, fingerprint, base, next);
      if (result === "conflict") return reply.code(409).send({ error: "Review changes" });
      if (result === "applied") saved(base.body === next.body ? "" : next.body);
      return { id: base.id };
    },
  );

  app.get<{ Params: { id: string } }>("/api/mobile/media/:id", async (req, reply) => {
    const image = await media.serveMedia(req.params.id);
    if (image === null || !IMAGE_TYPES.includes(image.mimeType)) return reply.code(404).send();
    return reply.type(image.mimeType).header("Cache-Control", "private, no-store").send(image.buffer);
  });

  app.put<{ Params: { id: string } }>("/api/mobile/notes/:id", async (req, reply) => {
    const id = req.params.id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
      return reply.code(400).send({ error: "Invalid capture ID" });
    }
    const staged: StagedMedia[] = [];
    const discard = () => Promise.all(staged.splice(0).map(file => file.discard()));
    // Clean up before replying, so a rejected upload never leaves files behind.
    const reject = async (code: number, error: string) => {
      await discard();
      return reply.code(code).send({ error });
    };
    const images: string[] = [];
    let committed = false;
    try {
      let fields = req.body;
      if (req.isMultipart()) {
        let size = 0;
        for await (const part of req.parts()) {
          if (part.type === "field") {
            if (part.fieldname !== "note" || typeof part.value !== "string" || part.valueTruncated) {
              return await reject(400, "Invalid note");
            }
            try { fields = JSON.parse(part.value) as unknown; }
            catch { return await reject(400, "Invalid note"); }
            continue;
          }
          const data = await part.toBuffer();
          size += data.length;
          if (size > MAX_IMAGE_BYTES || part.file.truncated) return await reject(413, "Images too large");
          if (part.fieldname !== "image" || !IMAGE_TYPES.includes(part.mimetype) || data.length === 0) {
            return await reject(400, "Invalid image");
          }
          images.push(part.mimetype, createHash("sha256").update(data).digest("hex"));
          staged.push(await media.stageImage(part.mimetype, data));
        }
      }
      const input = fields as { body?: unknown; title?: unknown; todo?: unknown; pinned?: unknown; tags?: unknown } | null;
      if (typeof input?.body !== "string" || (input.body.trim() === "" && staged.length === 0) ||
          (input.title !== undefined && typeof input.title !== "string") ||
          (input.tags !== undefined && !validTags(input.tags))) {
        return await reject(400, "Invalid capture");
      }
      const capture = {
        title: input.title ?? "", body: input.body, pinned: input.pinned === true,
        initialTagNames: input.tags ?? (input.todo === true ? ["TODO"] : []),
      };
      const fingerprint = createHash("sha256").update(JSON.stringify([capture, images])).digest("hex");
      const result = await db.createMobileNote(toNoteId(id), fingerprint, capture, staged.map(file => file.image));
      if (result === "conflict") return await reject(409, "Capture ID already in use");
      committed = result === "created";
      if (committed) saved(capture.body);
      return { id };
    } finally {
      if (!committed) await discard();
    }
  });
}
