import type { SqliteDb, SqlRow } from "./sqlite-db.ts";
import { NOTES_FTS_UPDATE_TRIGGER_SQL, SCHEMA_SQL, SIGHT_SCHEMA_SQL } from "./schema.ts";
import { extractUrls } from "./url-detect.ts";

const BASELINE_SCHEMA_VERSION = 1;

interface Migration {
  version: number;
  name: string;
  up: (db: SqliteDb) => void;
}

const MIGRATIONS: Migration[] = [
  {
    version: 2,
    name: "link metadata subsystem",
    up: (db) => {
      db.execRaw(SCHEMA_SQL);

      const noteRows = db.query("SELECT id, body FROM notes");
      for (const noteRow of noteRows) {
        const noteId = noteRow["id"];
        const body = noteRow["body"];
        if (typeof noteId !== "string" || typeof body !== "string") continue;
        const urls = Array.from(new Set(extractUrls(body)));
        urls.forEach((url, index) => {
          db.run(
            "INSERT OR IGNORE INTO note_links (note_id, url, position) VALUES (?, ?, ?)",
            [noteId, url, index],
          );
        });
      }

      if (hasTable(db, "link_previews")) {
        db.execRaw(`
INSERT OR IGNORE INTO link_metadata (
  url, image_url, status, fetched_at, updated_at
)
SELECT url, image_url, status, fetched_at, updated_at
FROM link_previews;
`);
      }
    },
  },
  {
    version: 3,
    name: "narrow notes fts update trigger",
    up: (db) => {
      db.execRaw(`
DROP TRIGGER IF EXISTS notes_fts_update;
${NOTES_FTS_UPDATE_TRIGGER_SQL}
`);
    },
  },
  {
    version: 4,
    name: "index tag note lookups",
    up: (db) => {
      if (!hasTable(db, "note_tags")) return;
      db.execRaw(
        "CREATE INDEX IF NOT EXISTS idx_note_tags_tag_id_note_id ON note_tags(tag_id, note_id)",
      );
    },
  },
  {
    version: 5,
    name: "fixed-instant reminders",
    up: (db) => {
      db.execRaw(SCHEMA_SQL);
    },
  },
  {
    version: 6,
    name: "notes kept in sight",
    up: (db) => { db.execRaw(SCHEMA_SQL); },
  },
  {
    version: 7,
    name: "optional one-week sight expiry",
    up: (db) => {
      // A fresh database already has the nullable column from SCHEMA_SQL.
      const expiry = db.query("PRAGMA table_info(in_sight)").find(row => row["name"] === "expires_at");
      if (expiry?.["notnull"] !== 1) return;
      db.execRaw(`
DROP TRIGGER IF EXISTS dismiss_in_sight;
ALTER TABLE in_sight RENAME TO in_sight_v6;
${SIGHT_SCHEMA_SQL}
`);
      // Extend active three-day timers from their original start, never revive expired ones.
      db.run(
        `INSERT INTO in_sight (note_id, expires_at)
         SELECT note_id, expires_at + ? FROM in_sight_v6 WHERE expires_at > ?
         ORDER BY expires_at, rowid`,
        [4 * 24 * 60 * 60 * 1000, Date.now()],
      );
      db.execRaw("DROP TABLE in_sight_v6");
    },
  },
  {
    version: 8,
    name: "snooze TODOs on the new tab page",
    up: (db) => { db.execRaw(SCHEMA_SQL); },
  },
  {
    version: 9,
    name: "retry-safe mobile captures",
    up: (db) => { db.execRaw(SCHEMA_SQL); },
  },
  {
    version: 10,
    name: "protect note edits from stale clients",
    up: (db) => {
      addColumnIfMissing(db, "notes", "revision", "revision INTEGER NOT NULL DEFAULT 1");
      db.execRaw(`
        CREATE TRIGGER IF NOT EXISTS note_content_revision
        AFTER UPDATE OF title, body, trashed ON notes
        WHEN NEW.title IS NOT OLD.title OR NEW.body IS NOT OLD.body OR NEW.trashed IS NOT OLD.trashed
        BEGIN
          UPDATE notes SET revision = OLD.revision + 1 WHERE id = NEW.id;
        END;
      `);
    },
  },
  {
    version: 11,
    name: "track TODO completion independently of archiving",
    up: (db) => {
      // Legacy archives have no explicit completion record, so keep their TODOs open.
      // For new completions store the archive flag to restore on Undo.
      addColumnIfMissing(db, "notes", "archived_before_completion", "archived_before_completion INTEGER");
      db.execRaw(`
        DROP TRIGGER IF EXISTS clear_todo_snooze;
        DROP TRIGGER IF EXISTS untag_todo;
        CREATE TRIGGER untag_todo AFTER DELETE ON note_tags
        WHEN OLD.tag_id IN (SELECT id FROM tags WHERE name = 'TODO' COLLATE NOCASE)
        BEGIN
          DELETE FROM todo_snoozes WHERE note_id = OLD.note_id;
          UPDATE notes SET archived_before_completion = NULL WHERE id = OLD.note_id;
        END;
        CREATE TRIGGER IF NOT EXISTS reopen_todo AFTER UPDATE OF archived ON notes
        WHEN NEW.archived = 0 AND NEW.archived_before_completion IS NOT NULL
        BEGIN
          UPDATE notes SET archived_before_completion = NULL WHERE id = NEW.id;
        END;
      `);
    },
  },
];

export const CURRENT_SCHEMA_VERSION =
  MIGRATIONS.at(-1)?.version ?? BASELINE_SCHEMA_VERSION;

function rowNumber(row: SqlRow | undefined, key: string): number {
  const value = row?.[key];
  if (typeof value !== "number") {
    throw new Error(`Expected ${key} to be a number`);
  }
  return value;
}

function getUserVersion(db: SqliteDb): number {
  return rowNumber(db.query("PRAGMA user_version")[0], "user_version");
}

function setUserVersion(db: SqliteDb, version: number): void {
  db.execRaw(`PRAGMA user_version = ${String(version)}`);
}

function hasTable(db: SqliteDb, tableName: string): boolean {
  return db.query(
    "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tableName],
  ).length > 0;
}

function hasColumn(db: SqliteDb, tableName: string, columnName: string): boolean {
  return db
    .query(`PRAGMA table_info(${tableName})`)
    .some((column) => column["name"] === columnName);
}

function addColumnIfMissing(
  db: SqliteDb,
  tableName: string,
  columnName: string,
  columnDefinition: string,
): void {
  if (!hasTable(db, tableName) || hasColumn(db, tableName, columnName)) return;
  db.execRaw(`ALTER TABLE ${tableName} ADD COLUMN ${columnDefinition}`);
}

function applyBaseline(db: SqliteDb): void {
  addColumnIfMissing(
    db,
    "notes",
    "pinned",
    "pinned INTEGER NOT NULL DEFAULT 0",
  );
  addColumnIfMissing(
    db,
    "notes",
    "archived",
    "archived INTEGER NOT NULL DEFAULT 0",
  );
  addColumnIfMissing(
    db,
    "notes",
    "trashed",
    "trashed INTEGER NOT NULL DEFAULT 0",
  );
  addColumnIfMissing(db, "tags", "icon", "icon TEXT DEFAULT NULL");

  db.execRaw(SCHEMA_SQL);

  db.execRaw(`
CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(pinned);
CREATE INDEX IF NOT EXISTS idx_notes_archived ON notes(archived);
CREATE INDEX IF NOT EXISTS idx_notes_trashed ON notes(trashed);
`);

  db.execRaw("INSERT INTO notes_fts(notes_fts) VALUES ('rebuild')");
}

export function migrate(db: SqliteDb): void {
  db.execRaw(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
`);

  let currentVersion = getUserVersion(db);
  if (currentVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${String(currentVersion)} is newer than supported version ${String(CURRENT_SCHEMA_VERSION)}`,
    );
  }

  if (currentVersion === CURRENT_SCHEMA_VERSION) return;

  db.execRaw("BEGIN");
  try {
    if (currentVersion === 0) {
      applyBaseline(db);
      setUserVersion(db, BASELINE_SCHEMA_VERSION);
      currentVersion = BASELINE_SCHEMA_VERSION;
    }

    for (const migration of MIGRATIONS) {
      if (migration.version <= currentVersion) continue;
      if (migration.version !== currentVersion + 1) {
        throw new Error(
          `Migration ${migration.name} has version ${String(migration.version)}, expected ${String(currentVersion + 1)}`,
        );
      }
      migration.up(db);
      setUserVersion(db, migration.version);
      currentVersion = migration.version;
    }

    db.execRaw("COMMIT");
  } catch (error) {
    db.execRaw("ROLLBACK");
    throw error;
  }
}
