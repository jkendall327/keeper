import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createKeeperDB, type KeeperDBDeps } from "../src/db/db-impl.ts";
import { formatSqliteTimestamp } from "../src/db/timestamps.ts";
import type { KeeperDB } from "../src/db/types.ts";
import { createBackupService } from "./backup-service.ts";
import { bufferToArrayBuffer, createMediaHandler, type MediaHandler } from "./media-handler.ts";
import { createSqliteAdapter } from "./sqlite-adapter.ts";
import { createSystemStatusService } from "./system-status.ts";

/** Notes in SQLite with their attachments on disk. */
export async function attachMedia(deps: KeeperDBDeps, mediaDir: string): Promise<{ db: KeeperDB; media: MediaHandler }> {
  const base = createKeeperDB(deps);
  const media = await createMediaHandler(mediaDir, deps.db);
  const db: KeeperDB = {
    ...base,
    storeMedia: (input) => media.storeMedia(input),
    deleteMedia: (id) => media.deleteMedia(id),
    deleteNote: (id) => media.deleteNotesWithMedia([id]),
    deleteNotes: (ids) => media.deleteNotesWithMedia(ids),
    async getMedia(id) {
      const file = await media.serveMedia(id);
      return file === null ? null : bufferToArrayBuffer(file.buffer);
    },
  };
  return { db, media };
}

/** Open everything stored under a data directory, creating it on the first run. */
export async function openLibrary(dataDir: string, deps: Partial<Omit<KeeperDBDeps, "db">> = {}) {
  mkdirSync(dataDir, { recursive: true });
  const databasePath = join(dataDir, "keeper.sqlite3");
  const mediaDir = join(dataDir, "media");
  const adapter = createSqliteAdapter(databasePath);
  const { db, media } = await attachMedia({
    generateId: () => randomUUID(),
    now: () => formatSqliteTimestamp(),
    ...deps,
    db: adapter,
  }, mediaDir);
  const backup = createBackupService({ dataDir, mediaDir, db: adapter });
  const system = createSystemStatusService({
    dataDir, mediaDir, backupDir: join(dataDir, "backups"), databasePath, db: adapter,
  });
  await system.runStartupChecks();
  return { adapter, db, media, mediaDir, backup, system };
}
