import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  unlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { CURRENT_SCHEMA_VERSION, migrate } from "../src/db/migrations.ts";
import { createKeeperArchive, readKeeperArchive, type ArchiveEntry } from "./keeper-archive.ts";
import { createSqliteAdapter, type ServerSqliteAdapter } from "./sqlite-adapter.ts";

export interface BackupManifest {
  app: "keeper";
  formatVersion: 1;
  createdAt: string;
  schemaVersion: number;
  includesMedia: boolean;
  counts: {
    notes: number;
    tags: number;
    media: number;
  };
}

export interface BackupService {
  createBackup(input?: { includeMedia?: boolean; saveCopy?: boolean; filenamePrefix?: string }): Promise<Buffer>;
  pausedRestore(): string | null;
  resumeMobile(id: string): void;
  restoreBackup(input: { archive: Buffer; pauseMobile?: boolean }): Promise<{ preRestoreBackupPath: string }>;
}

export interface BackupServiceOptions {
  dataDir: string;
  mediaDir: string;
  db: ServerSqliteAdapter;
}

export function createBackupService(options: BackupServiceOptions): BackupService {
  const { dataDir, mediaDir, db } = options;
  const backupDir = join(dataDir, "backups");

  return {
    pausedRestore() {
      const value = db.query("SELECT value FROM app_settings WHERE key = 'mobileRestorePause'")[0]?.["value"];
      return typeof value === "string" ? value : null;
    },
    resumeMobile(id) {
      db.run("DELETE FROM app_settings WHERE key = 'mobileRestorePause' AND value = ?", [id]);
    },
    async createBackup(input = {}) {
      const includeMedia = input.includeMedia ?? true;
      const archive = await createBackupArchive({
        db,
        dataDir,
        mediaDir,
        includeMedia,
        createdAt: new Date().toISOString(),
      });
      if (input.saveCopy === true) {
        await mkdir(backupDir, { recursive: true });
        const prefix = input.filenamePrefix ?? "keeper-backup";
        const path = join(backupDir, `${prefix}-${backupFilenameStamp()}-${randomUUID()}.keeper.zip`);
        await writeFile(path, archive, { flag: "wx", mode: 0o600 });
      }
      return archive;
    },

    async restoreBackup(input) {
      const tempDir = await mkdtemp(join(dataDir, ".keeper-restore-"));
      try {
        await mkdir(backupDir, { recursive: true });
        const { database, files, full } = await stageRestore(input.archive, tempDir, input.pauseMobile === true);
        const previous = db.query("SELECT filename FROM media").map(row => String(row["filename"]));
        const preRestoreBackupPath = join(backupDir, `pre-restore-${backupFilenameStamp()}-${randomUUID()}.keeper.zip`);
        await writeFile(preRestoreBackupPath, await this.createBackup(), { flag: "wx", mode: 0o600, flush: true });

        // UUID media are immutable. Publish missing files before the atomic DB swap.
        // A failed restore must never unlink a file used by the old database.
        const published: string[] = [];
        try {
          for (const file of files) {
            const destination = join(mediaDir, file);
            if (!full) {
              await access(destination).catch(() => { throw new Error("This database-only backup needs media missing from this computer"); });
              continue;
            }
            const source = join(tempDir, "media", file);
            try {
              await link(source, destination);
              published.push(destination);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
              if (!(await readFile(source)).equals(await readFile(destination))) {
                throw new Error("Existing media differs from the backup. Restore into an empty Keeper directory.", { cause: err });
              }
            }
          }
          await db.replaceDatabase(database);
        } catch (error) {
          for (const file of published) await unlink(file).catch(() => undefined);
          throw error;
        }
        if (full) {
          for (const file of previous) {
            if (!files.has(file)) await unlink(join(mediaDir, file)).catch(() => undefined);
          }
        }
        return { preRestoreBackupPath };
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    },
  };
}

function backupFilenameStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

export async function createBackupArchive(input: {
  db: Pick<ServerSqliteAdapter, "backup">;
  dataDir: string;
  mediaDir: string;
  includeMedia: boolean;
  createdAt: string;
}): Promise<Buffer> {
  const tempDir = await mkdtemp(join(input.dataDir, ".keeper-backup-"));
  const snapshotPath = join(tempDir, "keeper.sqlite3");

  try {
    await input.db.backup(snapshotPath);
    // The live database may already have changed. Use only the finished snapshot
    // for the inventory, counts and schema version.
    const { files, counts, schemaVersion } = inspectSnapshot(snapshotPath);
    const manifest: BackupManifest = {
      app: "keeper", formatVersion: 1, createdAt: input.createdAt, schemaVersion,
      includesMedia: input.includeMedia, counts,
    };
    const entries: ArchiveEntry[] = [
      { path: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
      { path: "keeper.sqlite3", data: await readFile(snapshotPath) },
    ];
    if (input.includeMedia) {
      for (const file of files) {
        const data = await readFile(join(input.mediaDir, file)).catch(() => {
          throw new Error(`Cannot back up missing or unreadable media: ${file}`);
        });
        entries.push({ path: `media/${file}`, data });
      }
    }
    return createKeeperArchive(entries);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function inspectSnapshot(path: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const schemaVersion = db.pragma("user_version", { simple: true }) as number;
    if (schemaVersion > CURRENT_SCHEMA_VERSION) throw new Error("Upgrade Keeper before restoring this backup");
    const files = new Set<string>();
    for (const file of db.prepare("SELECT filename FROM media ORDER BY filename").pluck().all()) {
      if (typeof file !== "string") throw new Error("Invalid media filename");
      assertSafeMediaFilename(file);
      if (files.has(file)) throw new Error("Duplicate media filename");
      files.add(file);
    }
    const counts = {
      notes: db.prepare("SELECT COUNT(*) FROM notes").pluck().get() as number,
      tags: db.prepare("SELECT COUNT(*) FROM tags").pluck().get() as number,
      media: files.size,
    };
    return { files, counts, schemaVersion };
  } finally {
    db.close();
  }
}

function parseManifest(buffer: Buffer | undefined): BackupManifest {
  if (buffer === undefined) throw new Error("Backup archive is missing manifest.json");
  const parsed = JSON.parse(buffer.toString("utf8")) as {
    app?: unknown;
    formatVersion?: unknown;
    createdAt?: unknown;
    schemaVersion?: unknown;
    includesMedia?: unknown;
    counts?: unknown;
  };
  if (parsed.app !== "keeper" || parsed.formatVersion !== 1) {
    throw new Error("Backup archive manifest is invalid");
  }
  if (
    typeof parsed.createdAt !== "string" ||
    typeof parsed.schemaVersion !== "number" ||
    typeof parsed.includesMedia !== "boolean" ||
    !isManifestCounts(parsed.counts)
  ) {
    throw new Error("Backup archive manifest is incomplete");
  }
  return {
    app: "keeper",
    formatVersion: 1,
    createdAt: parsed.createdAt,
    schemaVersion: parsed.schemaVersion,
    includesMedia: parsed.includesMedia,
    counts: parsed.counts,
  };
}

function isManifestCounts(value: unknown): value is BackupManifest["counts"] {
  if (typeof value !== "object" || value === null) return false;
  const counts = value as Record<string, unknown>;
  return (
    typeof counts["notes"] === "number" &&
    typeof counts["tags"] === "number" &&
    typeof counts["media"] === "number"
  );
}

// Used by actual restores and nightly drills. The caller owns an empty, private
// directory under dataDir so no plaintext ever needs to enter the sync folder.
export async function stageRestore(archive: Buffer, directory: string, pauseMobile = false) {
  const entries = readKeeperArchive(archive);
  const manifest = parseManifest(entries.get("manifest.json"));
  const data = entries.get("keeper.sqlite3");
  if (data === undefined) throw new Error("Backup archive is missing keeper.sqlite3");
  const database = join(directory, "keeper.sqlite3");
  await writeFile(database, data, { flag: "wx", mode: 0o600 });
  const { files, counts, schemaVersion } = inspectSnapshot(database);
  if (schemaVersion !== manifest.schemaVersion || counts.notes !== manifest.counts.notes ||
      counts.tags !== manifest.counts.tags || counts.media !== manifest.counts.media) {
    throw new Error("The backup inventory does not match the database");
  }
  if (entries.size !== 2 + (manifest.includesMedia ? files.size : 0)) throw new Error("Incomplete backup media inventory");
  if (manifest.includesMedia) {
    await mkdir(join(directory, "media"));
    for (const file of files) {
      const contents = entries.get(`media/${file}`);
      if (contents === undefined) throw new Error("Backup is missing a media file");
      await writeFile(join(directory, "media", file), contents, { flag: "wx", mode: 0o600, flush: true });
    }
  }
  const adapter = createSqliteAdapter(database);
  try {
    migrate(adapter);
    if (adapter.query("PRAGMA integrity_check")[0]?.["integrity_check"] !== "ok") {
      throw new Error("Backup database failed integrity_check");
    }
    if (adapter.query("PRAGMA foreign_key_check").length > 0) throw new Error("Backup database failed foreign_key_check");
    adapter.run("DELETE FROM app_settings WHERE key = 'mobileRestorePause'");
    if (pauseMobile) adapter.run("INSERT INTO app_settings(key,value) VALUES('mobileRestorePause', ?)", [randomUUID()]);
  } finally {
    adapter.close();
  }
  return { database, files, full: manifest.includesMedia };
}

function assertSafeMediaFilename(filename: string) {
  if (
    filename === "" ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename === "." ||
    filename === ".."
  ) {
    throw new Error(`Invalid media filename in backup: ${filename}`);
  }
}
