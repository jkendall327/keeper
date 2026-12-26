import { isIP } from "node:net";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  KeeperDB,
  AutoTagRuleInput,
  CreateNoteInput,
  DeletedTag,
  SetReminderInput,
  UpdateAppSettingsInput,
  UpdateNoteInput,
} from "../src/db/types.ts";
import { type TodoChange, RevisionConflict, isTodoTag, IMAGE_TYPES, MAX_IMAGE_BYTES, SightConflict, normalizePopularTagSuggestionLimit, toNoteId, toNoteIds } from "../src/db/types.ts";
import { bufferToArrayBuffer, type MediaHandler, type StagedMedia } from "./media-handler.ts";
import { truncateExtensionTitle } from "../src/utils/extension-title.ts";
import { createEventBroadcaster } from "./events.ts";
import { createLinkMetadataQueue } from "./link-preview-queue.ts";
import type { BackupService } from "./backup-service.ts";
import type { SystemStatusService } from "./system-status.ts";
import { validateSearch } from "../src/search-filters.ts";
import { registerMobileRoutes } from "./mobile.ts";
import { createReminderScheduler } from "./reminder-scheduler.ts";

// Keeper has no login. It relies on being reachable only from this computer or
// through a private HTTPS address. Any web page can still make the browser send
// requests here, either directly or by pointing its own domain at 127.0.0.1.
function isTrustedRequest(req: FastifyRequest): boolean {
  // Browsers add this only for HTTPS and localhost, and pages can't fake it. A
  // domain pointed at 127.0.0.1 has no certificate, so it never carries one.
  // A bare address, such as the dev server's on the LAN, can't be repointed.
  const site = req.headers["sec-fetch-site"];
  if (site === undefined && isIP(req.hostname.replace(/^\[|\]$/g, "")) === 0 &&
      !/^(localhost|.+\.localhost|.+\.ts\.net)$/i.test(req.hostname)) return false;
  // Other pages can't read a response, but these take effect without one.
  const changes = (req.method !== "GET" && req.method !== "HEAD") || req.routeOptions.url === "/api/backup";
  const extension = /^[a-z-]+-extension:/.test(req.headers.origin ?? "");
  return !changes || extension || site !== "cross-site";
}

export function registerRoutes(
  app: FastifyInstance,
  db: KeeperDB,
  media: MediaHandler,
  backup?: BackupService,
  system?: SystemStatusService,
  mobile?: FastifyInstance,
): void {
  app.addHook("onRequest", async (req, reply) => {
    if (!isTrustedRequest(req)) return reply.code(403).send({ error: "Request not allowed from this site" });
  });
  const { broadcast, registerEventRoutes } = createEventBroadcaster();
  const linkMetadataQueue = createLinkMetadataQueue({
    db,
    log: app.log,
    broadcast,
  });
  const reminderScheduler = createReminderScheduler({
    db,
    log: app.log,
    broadcast,
  });
  app.addHook("onClose", () => {
    linkMetadataQueue.stop();
    reminderScheduler.stop();
  });
  void linkMetadataQueue.start();
  reminderScheduler.start();

  // A restore needs exclusive access from the pre-restore snapshot through
  // the database swap, including uploads already in flight on either listener.
  const writers = new Set<FastifyRequest>();
  let restoring = false;
  if (backup !== undefined) {
    for (const listener of [app, mobile]) {
      if (listener === undefined) continue;
      listener.addHook("onRequest", async (req, reply) => {
        if (listener === mobile && req.url.startsWith("/api/mobile/") &&
            req.routeOptions.url !== "/api/mobile/update" && backup.pausedRestore() !== null) {
          return reply.code(503).send({ error: "Sync paused after restore" });
        }
        if (req.method === "GET" || req.method === "HEAD" || req.routeOptions.url === "/api/restore") return;
        if (restoring) return reply.code(503).send({ error: "Restore in progress" });
        writers.add(req);
        reply.raw.once("close", () => writers.delete(req));
      });
      listener.addHook("onResponse", (req, _reply, done) => {
        writers.delete(req);
        done();
      });
    }
  }
  registerEventRoutes(app);
  if (mobile !== undefined) {
    registerMobileRoutes(mobile, db, media, (body) => {
      broadcast("refresh");
      reminderScheduler.scheduleChanged();
      if (body !== "") void linkMetadataQueue.enqueueFromBody(body);
    });
  }

  // ── Health & status ───────────────────────

  if (system !== undefined) {
    app.get("/api/health", async (_req, reply) => {
      const health = await system.getHealth();
      return reply.code(health.status === "error" ? 503 : 200).send(health);
    });

    app.get("/api/status", async () => {
      return system.getStatus();
    });
  }

  // ── Notes ──────────────────────────────────

  app.post<{ Body: CreateNoteInput }>("/api/notes", async (req, reply) => {
    const staged: StagedMedia[] = [];
    const discard = () => Promise.all(staged.splice(0).map(file => file.discard()));
    // Clean up before replying, so a rejected upload never leaves files behind.
    const reject = async (code: number, error: string) => {
      await discard();
      return reply.code(code).send({ error });
    };
    const isExtensionNote = req.headers["x-keeper-source"] === "extension";
    let note;
    try {
      let input = { ...req.body };
      if (req.isMultipart()) {
        let fields: string | undefined;
        let size = 0;
        for await (const part of req.parts({ limits: { fileSize: MAX_IMAGE_BYTES } })) {
          if (part.type === "field") {
            if (part.fieldname === "note" && typeof part.value === "string") fields = part.value;
            continue;
          }
          const data = await part.toBuffer();
          size += data.length;
          if (size > MAX_IMAGE_BYTES || part.file.truncated) {
            return await reject(413, "Images exceed 50 MB");
          }
          if (part.fieldname !== "image" || !IMAGE_TYPES.includes(part.mimetype) || data.length === 0) {
            return await reject(400, "Invalid image");
          }
          staged.push(await media.stageImage(part.mimetype, data));
        }
        if (fields === undefined || staged.length === 0) {
          return await reject(400, "Missing note or image");
        }
        try {
          input = JSON.parse(fields) as CreateNoteInput;
          if (typeof input.body !== "string") return await reject(400, "Invalid note");
        } catch {
          return await reject(400, "Invalid note");
        }
      }
      if (isExtensionNote && input.title !== undefined) {
        const settings = await db.getAppSettings();
        input.title = truncateExtensionTitle(input.title, settings.extensionTitleMaxLength);
      }
      note = await db.createNote(input, staged.map(file => file.image));
    } catch (error) {
      if (error instanceof SightConflict) return await reject(409, error.message);
      throw error;
    } finally {
      // Slot conflicts, invalid later files and failed writes must leave no attachments behind.
      if (note === undefined) await discard();
    }
    const sourceId = req.headers["x-keeper-source-id"];
    broadcast(
      isExtensionNote ? "extension-note-created" : "refresh",
      typeof sourceId === "string" ? sourceId : undefined,
    );
    void linkMetadataQueue.enqueueFromBody(note.body);
    return note;
  });

  app.get("/api/views/todos", () => db.getOpenTodos());
  app.get("/api/todos", () => db.getTodoPreview(Date.now()));

  app.put<{ Params: { id: string }; Body: TodoChange | null | undefined }>("/api/todos/:id", async (req, reply) => {
    const change = req.body;
    if (change === null || typeof change !== "object" || ("completed" in change
      ? typeof change.completed !== "boolean"
      : change.snoozedUntil !== null && !Number.isSafeInteger(change.snoozedUntil))) {
      return reply.code(400).send({ error: "Invalid TODO change" });
    }
    if (!await db.updateTodo(toNoteId(req.params.id), change)) {
      return reply.code(409).send({ error: "TODO no longer available" });
    }
    if ("completed" in change) {
      reminderScheduler.scheduleChanged();
      broadcast("refresh");
    }
    return {};
  });

  app.get("/api/in-sight", () => db.getInSight());

  app.put<{ Params: { id: string }; Body: { replaceId?: string; autoExpire?: boolean; restoreExpiry?: number | null } | undefined }>(
    "/api/in-sight/:id",
    async (req, reply) => {
      const replaceId = req.body?.replaceId;
      const autoExpire = req.body?.autoExpire;
      const restoreExpiry = req.body?.restoreExpiry;
      if (restoreExpiry != null && !Number.isSafeInteger(restoreExpiry)) {
        return reply.code(400).send({ error: "Invalid expiry" });
      }
      if (autoExpire !== undefined && typeof autoExpire !== "boolean") {
        return reply.code(400).send({ error: "Invalid expiry option" });
      }
      try {
        await db.keepInSight(toNoteId(req.params.id), replaceId === undefined ? undefined : toNoteId(replaceId), autoExpire, restoreExpiry);
      } catch (error) {
        if (error instanceof SightConflict) return reply.code(409).send({ error: error.message });
        throw error;
      }
      broadcast("sight-changed");
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>("/api/in-sight/:id", async (req) => {
    await db.dismissFromSight(toNoteId(req.params.id));
    broadcast("sight-changed");
    return { ok: true };
  });

  app.get("/api/notes", async () => {
    return db.getAllNotes();
  });

  app.post<{ Body: { ids: string[] } }>(
    "/api/notes/resolve",
    async (req, reply) => {
      if (!Array.isArray(req.body.ids) || !req.body.ids.every((id) => typeof id === "string")) {
        return reply.code(400).send({ error: "ids must be an array of note IDs" });
      }
      return db.resolveNotes(toNoteIds(req.body.ids));
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/notes/:id",
    async (req, reply) => {
      const note = await db.getNote(toNoteId(req.params.id));
      if (note === null) {
        return reply.code(404).send({ error: "Not found" });
      }
      return note;
    },
  );

  app.put<{ Params: { id: string }; Body: Omit<UpdateNoteInput, "id"> }>(
    "/api/notes/:id",
    async (req, reply) => {
      try {
        const note = await db.updateNote({ ...req.body, id: toNoteId(req.params.id) });
        void linkMetadataQueue.enqueueFromBody(note.body);
        return note;
      } catch (error) {
        if (error instanceof RevisionConflict) return reply.code(409).send({ current: error.current });
        throw error;
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/notes/:id",
    async (req) => {
      await db.deleteNote(toNoteId(req.params.id));
      reminderScheduler.scheduleChanged();
      return {};
    },
  );

  app.post<{ Body: { ids: string[] } }>(
    "/api/notes/delete",
    async (req) => {
      await db.deleteNotes(toNoteIds(req.body.ids));
      reminderScheduler.scheduleChanged();
      return {};
    },
  );

  app.post<{ Body: { ids: string[]; archived?: boolean } }>(
    "/api/notes/archive",
    (req) => db.archiveNotes(toNoteIds(req.body.ids), req.body.archived !== false),
  );

  app.post("/api/notes/deduplicate", async () => {
    const result = await db.deduplicateNotes();
    reminderScheduler.scheduleChanged();
    return result;
  });

  app.post("/api/notes/archive-tagged", async () => {
    return db.archiveTaggedNotes();
  });

  app.post<{ Params: { id: string } }>(
    "/api/notes/:id/trash",
    async (req) => {
      await db.trashNote(toNoteId(req.params.id));
      reminderScheduler.scheduleChanged();
      return {};
    },
  );

  app.post<{ Body: { ids: string[] } }>(
    "/api/notes/trash",
    async (req) => {
      await db.trashNotes(toNoteIds(req.body.ids));
      reminderScheduler.scheduleChanged();
      if (req.headers["x-keeper-source"] === "extension") broadcast("refresh");
      return {};
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/notes/:id/restore",
    async (req) => {
      await db.restoreNote(toNoteId(req.params.id));
      reminderScheduler.scheduleChanged();
      return {};
    },
  );

  app.post<{ Body: { ids: string[] } }>(
    "/api/notes/restore",
    async (req) => {
      await db.restoreNotes(toNoteIds(req.body.ids));
      reminderScheduler.scheduleChanged();
      return {};
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/notes/:id/pin",
    async (req) => {
      return db.togglePinNote(toNoteId(req.params.id));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/notes/:id/archive",
    async (req) => {
      const note = await db.toggleArchiveNote(toNoteId(req.params.id));
      if (note.tags.some(isTodoTag)) reminderScheduler.scheduleChanged();
      return note;
    },
  );

  // ── Reminders ──────────────────────────────

  app.get("/api/reminders", async () => {
    return db.getReminders();
  });

  app.get("/api/reminders/summary", async () => {
    return db.getReminderSummary();
  });

  app.get<{ Params: { noteId: string } }>(
    "/api/notes/:noteId/reminder",
    async (req, reply) => {
      const reminder = await db.getReminder(toNoteId(req.params.noteId));
      if (reminder === null) return reply.code(404).send({ error: "Not found" });
      return reminder;
    },
  );

  app.put<{
    Params: { noteId: string };
    Body: Omit<SetReminderInput, "noteId">;
  }>(
    "/api/notes/:noteId/reminder",
    async (req, reply) => {
      try {
        const reminder = await db.setReminder({
          ...req.body,
          noteId: toNoteId(req.params.noteId),
        });
        reminderScheduler.scheduleChanged();
        broadcast("reminders-changed");
        return reminder;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid reminder";
        return reply.code(400).send({ error: message });
      }
    },
  );

  app.delete<{ Params: { noteId: string } }>(
    "/api/notes/:noteId/reminder",
    async (req) => {
      await db.deleteReminder(toNoteId(req.params.noteId));
      reminderScheduler.scheduleChanged();
      broadcast("reminders-changed");
      return {};
    },
  );

  app.post("/api/reminders/acknowledge", async () => {
    const acknowledgedCount = await db.acknowledgeDueReminders(Date.now());
    if (acknowledgedCount > 0) broadcast("reminders-changed");
    return { acknowledgedCount };
  });

  // ── Tags ───────────────────────────────────

  app.get("/api/tags", async () => {
    return db.getAllTags();
  });

  app.get<{ Querystring: { noteId?: string; limit?: string } }>(
    "/api/tags/popular-suggestions",
    async (req, reply) => {
      if (req.query.noteId === undefined) {
        return reply.code(400).send({ error: "noteId is required" });
      }

      try {
        const limit = normalizePopularTagSuggestionLimit(Number(req.query.limit ?? "5"));
        return await db.getPopularTagSuggestions(toNoteId(req.query.noteId), limit);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid popular tag suggestion request";
        return reply.code(400).send({ error: message });
      }
    },
  );

  app.post<{ Params: { noteId: string }; Body: { name: string } }>(
    "/api/notes/:noteId/tags",
    async (req) => {
      return db.addTag(toNoteId(req.params.noteId), req.body.name);
    },
  );

  app.delete<{ Params: { noteId: string; tagName: string } }>(
    "/api/notes/:noteId/tags/:tagName",
    async (req) => {
      return db.removeTag(toNoteId(req.params.noteId), req.params.tagName);
    },
  );

  app.post<{ Body: { noteIds: string[]; tagName: string } }>(
    "/api/notes/tags/add",
    async (req) => {
      await db.addTagToNotes(toNoteIds(req.body.noteIds), req.body.tagName);
      return {};
    },
  );

  app.post<{ Body: { noteIds: string[]; tagName: string } }>(
    "/api/notes/tags/remove",
    async (req) => {
      await db.removeTagFromNotes(toNoteIds(req.body.noteIds), req.body.tagName);
      return {};
    },
  );

  app.put<{ Body: { oldName: string; newName: string } }>(
    "/api/tags/rename",
    async (req) => {
      await db.renameTag(req.body.oldName, req.body.newName);
      return {};
    },
  );

  app.put<{ Params: { id: string }; Body: { icon: string | null } }>(
    "/api/tags/:id/icon",
    async (req) => {
      await db.updateTagIcon(Number(req.params.id), req.body.icon);
      return {};
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/tags/:id",
    async (req) => {
      const deleted = await db.deleteTag(Number(req.params.id));
      // Completed TODOs keep their reminders quiet only while they are TODOs.
      if (deleted !== null && isTodoTag(deleted)) reminderScheduler.scheduleChanged();
      return { deleted };
    },
  );

  app.post<{ Body: DeletedTag }>("/api/tags/undelete", async (req) => {
    await db.restoreTag(req.body);
    if (isTodoTag(req.body)) reminderScheduler.scheduleChanged();
    return {};
  });

  // ── Search & Views ─────────────────────────

  app.get<{ Querystring: Record<string, unknown> }>("/api/search", async (req) => {
    const { tags, links, trashed, duplicates } = req.query;
    const { q, ...filters } = validateSearch({
      ...req.query,
      tags: typeof tags === "string" ? tags.split(",").map(Number) : [],
      links: links === "true",
      duplicates: duplicates === "true",
    });
    return db.search(q ?? "", { ...filters, trashed: trashed === "true" });
  });

  app.get("/api/views/untagged", async () => {
    return db.getUntaggedNotes();
  });

  app.get("/api/views/links", async () => {
    return db.getLinkedNotes();
  });

  app.get("/api/views/duplicates", async () => {
    return db.getDuplicateNotes();
  });

  app.get("/api/views/archived", async () => {
    return db.getArchivedNotes();
  });

  app.get("/api/views/trash", async () => {
    return db.getTrashedNotes();
  });

  app.get<{ Params: { tagId: string } }>(
    "/api/views/tag/:tagId",
    async (req) => {
      return db.getNotesForTag(Number(req.params.tagId));
    },
  );

  // ── Autotag rules ─────────────────────────

  function sendRuleError(reply: FastifyReply, error: unknown) {
    const message = error instanceof Error ? error.message : "Invalid autotag rule";
    return reply.code(400).send({ error: message });
  }

  app.get("/api/auto-tag-rules", async () => {
    return db.getAutoTagRules();
  });

  app.post<{ Body: AutoTagRuleInput }>(
    "/api/auto-tag-rules",
    async (req, reply) => {
      try {
        return await db.createAutoTagRule(req.body);
      } catch (error) {
        return sendRuleError(reply, error);
      }
    },
  );

  app.put<{ Params: { id: string }; Body: AutoTagRuleInput }>(
    "/api/auto-tag-rules/:id",
    async (req, reply) => {
      try {
        return await db.updateAutoTagRule({
          ...req.body,
          id: Number(req.params.id),
        });
      } catch (error) {
        return sendRuleError(reply, error);
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/auto-tag-rules/:id",
    async (req) => {
      await db.deleteAutoTagRule(Number(req.params.id));
      return {};
    },
  );

  app.post("/api/auto-tag-rules/run", async (req) => {
    const result = await db.runAutoTagRules();
    if (result.appliedTagCount > 0 || result.archivedNoteCount > 0) {
      const sourceId = req.headers["x-keeper-source-id"];
      broadcast("refresh", typeof sourceId === "string" ? sourceId : undefined);
    }
    return result;
  });

  // ── App settings ─────────────────────────

  app.get("/api/settings", async () => {
    return db.getAppSettings();
  });

  app.put<{ Body: UpdateAppSettingsInput }>(
    "/api/settings",
    async (req, reply) => {
      try {
        return await db.updateAppSettings(req.body);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid settings";
        return reply.code(400).send({ error: message });
      }
    },
  );

  // ── Backup & Restore ─────────────────────

  app.get("/api/backup/status", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return {
      warning: (await system?.getBackupHealth())?.warning ?? null,
      pausedRestore: backup?.pausedRestore() ?? null,
    };
  });
  if (backup !== undefined) {
    app.post<{ Body: { id?: string } | null }>("/api/backup/resume", async (req, reply) => {
      const id = req.body?.id;
      if (typeof id !== "string" || id !== backup.pausedRestore()) {
        return reply.code(409).send({ error: "Restore status changed. Refresh Keeper." });
      }
      backup.resumeMobile(id);
      return { resumed: true };
    });
    app.get<{ Querystring: { includeMedia?: string } }>(
      "/api/backup",
      async (req, reply) => {
        const includeMedia = req.query.includeMedia !== "false";
        const archive = await backup.createBackup({ includeMedia, saveCopy: true });
        const stamp = new Date().toISOString().slice(0, 10);
        return reply
          .header("Content-Type", "application/zip")
          .header("Content-Disposition", `attachment; filename="keeper-backup-${stamp}.keeper.zip"`)
          .send(archive);
      },
    );

    app.post("/api/restore", async (req, reply) => {
      const parts = req.parts({ limits: { files: 1, fileSize: 512 * 1024 * 1024 } });
      let archive: Buffer | undefined;

      for await (const part of parts) {
        if (part.type === "file") {
          archive = await part.toBuffer();
          if (part.file.truncated) return reply.code(413).send({ error: "Backup exceeds 512 MiB" });
        }
      }

      if (archive === undefined) {
        return reply.code(400).send({ error: "No backup archive uploaded" });
      }

      if (restoring || writers.size > 0) return reply.code(409).send({ error: "Keeper is busy. Try restoring again." });
      restoring = true;
      try {
        const result = await backup.restoreBackup({ archive, pauseMobile: mobile !== undefined });
        reminderScheduler.scheduleChanged();
        broadcast("refresh");
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unable to restore backup";
        return await reply.code(400).send({ error: message });
      } finally {
        restoring = false;
      }
    });
  }

  // ── Link metadata ─────────────────────────

  app.get<{ Querystring: { url?: string } }>(
    "/api/link-metadata",
    async (req, reply) => {
      if (req.query.url === undefined) {
        return reply.code(400).send({ error: "url is required" });
      }
      const metadata = await db.getLinkMetadata(req.query.url);
      if (metadata === null) {
        return reply.code(404).send({ error: "Not found" });
      }
      return metadata;
    },
  );

  // ── Media ──────────────────────────────────

  app.post("/api/media", async (req) => {
    const parts = req.parts();
    let noteId = "";
    let mimeType = "";
    let fileBuffer: Buffer | undefined;

    for await (const part of parts) {
      if (part.type === "field") {
        if (part.fieldname === "noteId") noteId = part.value as string;
        else if (part.fieldname === "mimeType") mimeType = part.value as string;
      } else {
        fileBuffer = await part.toBuffer();
      }
    }

    if (fileBuffer === undefined) throw new Error("No file uploaded");

    return media.storeMedia({
      noteId: toNoteId(noteId),
      mimeType,
      data: bufferToArrayBuffer(fileBuffer),
    });
  });

  app.get<{ Params: { id: string } }>(
    "/api/media/:id",
    async (req, reply) => {
      const result = await media.serveMedia(req.params.id);
      if (result === null) {
        return reply.code(404).send({ error: "Media not found" });
      }
      return reply
        .header("Content-Type", result.mimeType)
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .send(result.buffer);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/media/:id",
    async (req) => {
      await media.deleteMedia(req.params.id);
      return {};
    },
  );

  app.get<{ Params: { noteId: string } }>(
    "/api/notes/:noteId/media",
    async (req) => {
      return db.getMediaForNote(toNoteId(req.params.noteId));
    },
  );
}
