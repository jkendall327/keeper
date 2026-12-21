import { describe, expect, it } from "vitest";
import { createTestDb } from "./test-db.ts";
import { createKeeperDB } from "../db-impl.ts";
import { CURRENT_SCHEMA_VERSION, migrate } from "../migrations.ts";
import { toNoteId } from "../types.ts";

function scalarNumber(value: unknown): number {
  if (typeof value !== "number") {
    throw new Error("Expected numeric SQLite value");
  }
  return value;
}

function triggerSql(db: ReturnType<typeof createTestDb>, triggerName: string): string {
  const sql = db.query("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?", [
    triggerName,
  ])[0]?.["sql"];
  if (typeof sql !== "string") {
    throw new Error(`Missing trigger: ${triggerName}`);
  }
  return sql;
}

describe("database migrations", () => {
  it("reopens legacy archived TODOs in place and keeps later completions closed across startup", async () => {
    const db = createTestDb();
    migrate(db);
    db.execRaw(`
      DROP TRIGGER untag_todo;
      DROP TRIGGER reopen_todo;
      ALTER TABLE notes DROP COLUMN archived_before_completion;
      INSERT INTO notes (id, body, archived) VALUES ('old', 'Task', 1);
      INSERT INTO tags (name) VALUES ('TODO');
      INSERT INTO note_tags SELECT 'old', id FROM tags WHERE name = 'TODO';
      PRAGMA user_version = 10;
    `);
    const api = createKeeperDB({ db, generateId: () => "test", now: () => "2026-01-01" });
    expect(await api.getOpenTodos()).toMatchObject([{ id: "old", archived: true }]);
    await api.updateTodo(toNoteId("old"), { completed: true });
    migrate(db);
    expect(await api.getOpenTodos()).toEqual([]);
    expect(await api.getArchivedNotes()).toMatchObject([{ id: "old", todoCompleted: true }]);
  });

  it("extends only live v6 timers and still removes untimed items on archive or deletion", () => {
    const db = createTestDb();
    migrate(db);
    db.execRaw(`
      DROP TABLE in_sight;
      CREATE TABLE in_sight (
        note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      INSERT INTO notes (id, body) VALUES ('live', 'A'), ('expired', 'B');
      PRAGMA user_version = 6;
    `);
    const day = 86_400_000;
    const now = Date.now();
    db.run("INSERT INTO in_sight VALUES ('live', ?), ('expired', ?)", [now + day, now - day]);
    migrate(db);
    migrate(db);
    expect(db.query("SELECT * FROM in_sight")).toEqual([{ note_id: "live", expires_at: now + 5 * day }]);
    db.execRaw(`
      UPDATE in_sight SET expires_at = NULL;
      INSERT INTO in_sight VALUES ('expired', NULL);
      UPDATE notes SET archived = 1 WHERE id = 'live';
      DELETE FROM notes WHERE id = 'expired';
    `);
    expect(db.query("SELECT * FROM in_sight")).toEqual([]);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("bootstraps a fresh database to the current schema version", () => {
    const db = createTestDb();

    migrate(db);

    const columns = db.query("PRAGMA table_info(notes)").map((row) => row["name"]);
    expect(columns).toContain("pinned");
    expect(columns).toContain("archived");
    expect(columns).toContain("trashed");

    const tagColumns = db.query("PRAGMA table_info(tags)").map((row) => row["name"]);
    expect(tagColumns).toContain("icon");

    const userVersion = scalarNumber(
      db.query("PRAGMA user_version")[0]?.["user_version"],
    );
    expect(userVersion).toBe(CURRENT_SCHEMA_VERSION);

    const ftsUpdateTrigger = triggerSql(db, "notes_fts_update");
    expect(ftsUpdateTrigger).toContain("AFTER UPDATE OF title, body ON notes");
    expect(ftsUpdateTrigger).toContain(
      "WHEN OLD.title IS NOT NEW.title OR OLD.body IS NOT NEW.body",
    );

    const tagLookupIndex = db.query(
      "SELECT 1 AS found FROM sqlite_master WHERE type = 'index' AND name = 'idx_note_tags_tag_id_note_id'",
    );
    expect(tagLookupIndex).toEqual([{ found: 1 }]);

    const reminderColumns = db.query("PRAGMA table_info(reminders)").map((row) => row["name"]);
    expect(reminderColumns).toEqual(expect.arrayContaining([
      "note_id",
      "due_at_utc_ms",
      "scheduled_time_zone",
      "scheduled_local",
      "surfaced_at_utc_ms",
      "acknowledged_at_utc_ms",
    ]));
  });

  it("marks an already-migrated database without rerunning the baseline", () => {
    const db = createTestDb();
    migrate(db);

    db.execRaw(`
INSERT INTO notes (id, title, body, has_links, pinned, archived, trashed, created_at, updated_at)
VALUES ('note-1', 'Stable', 'Already migrated', 0, 0, 0, 0, '2025-01-01', '2025-01-01');
`);

    migrate(db);

    const rows = db.query("SELECT id, title FROM notes");
    expect(rows).toEqual([{ id: "note-1", title: "Stable" }]);
  });

  it("upgrades the unversioned legacy schema while preserving data", async () => {
    const db = createTestDb();
    db.execRaw(`
CREATE TABLE notes (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  has_links  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE tags (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);

INSERT INTO notes (id, title, body, has_links, created_at, updated_at)
VALUES ('legacy-note', 'Legacy note', 'This should stay searchable', 0, '2025-01-01', '2025-01-01');
INSERT INTO tags (name) VALUES ('keep');
INSERT INTO note_tags (note_id, tag_id) VALUES ('legacy-note', 1);
`);

    const api = createKeeperDB({
      db,
      generateId: () => "new-id",
      now: () => "2025-01-15 12:00:00",
    });

    const note = await api.getNote(toNoteId("legacy-note"));
    expect(note).toMatchObject({
      id: "legacy-note",
      title: "Legacy note",
      body: "This should stay searchable",
      pinned: false,
      archived: false,
      trashed: false,
    });
    expect(note?.tags).toEqual([{ id: 1, name: "keep", icon: null }]);

    const searchResults = await api.search("searchable");
    expect(searchResults).toHaveLength(1);
    expect(searchResults[0]?.id).toBe("legacy-note");

    const userVersion = scalarNumber(
      db.query("PRAGMA user_version")[0]?.["user_version"],
    );
    expect(userVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it("rejects databases from a newer schema version", () => {
    const db = createTestDb();
    db.execRaw(`PRAGMA user_version = ${String(CURRENT_SCHEMA_VERSION + 1)}`);

    expect(() => {
      migrate(db);
    }).toThrow(/newer than supported/);
  });

  it("replaces the broad FTS update trigger in existing databases", () => {
    const db = createTestDb();
    db.execRaw(`
CREATE TABLE notes (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  has_links  INTEGER NOT NULL DEFAULT 0,
  pinned     INTEGER NOT NULL DEFAULT 0,
  archived   INTEGER NOT NULL DEFAULT 0,
  trashed    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE VIRTUAL TABLE notes_fts USING fts5(
  title,
  body,
  content='notes',
  content_rowid='rowid'
);

CREATE TRIGGER notes_fts_update AFTER UPDATE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.body);
  INSERT INTO notes_fts(rowid, title, body)
  VALUES (NEW.rowid, NEW.title, NEW.body);
END;

PRAGMA user_version = 2;
`);

    migrate(db);

    const ftsUpdateTrigger = triggerSql(db, "notes_fts_update");
    expect(ftsUpdateTrigger).toContain("AFTER UPDATE OF title, body ON notes");
    expect(ftsUpdateTrigger).not.toContain("AFTER UPDATE ON notes");

    const userVersion = scalarNumber(
      db.query("PRAGMA user_version")[0]?.["user_version"],
    );
    expect(userVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it("adds the tag lookup index to an existing current-schema database", () => {
    const db = createTestDb();
    migrate(db);
    db.execRaw(`
DROP INDEX idx_note_tags_tag_id_note_id;
PRAGMA user_version = 3;
`);

    migrate(db);

    const indexRows = db.query(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_note_tags_tag_id_note_id'",
    );
    expect(indexRows).toEqual([
      { sql: "CREATE INDEX idx_note_tags_tag_id_note_id ON note_tags(tag_id, note_id)" },
    ]);
    expect(
      scalarNumber(db.query("PRAGMA user_version")[0]?.["user_version"]),
    ).toBe(CURRENT_SCHEMA_VERSION);
  });

  it("adds reminders when upgrading a version 4 database", () => {
    const db = createTestDb();
    migrate(db);
    db.execRaw(`
DROP TABLE reminders;
PRAGMA user_version = 4;
`);

    migrate(db);

    expect(db.query(
      "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'reminders'",
    )).toEqual([{ found: 1 }]);
    expect(
      scalarNumber(db.query("PRAGMA user_version")[0]?.["user_version"]),
    ).toBe(CURRENT_SCHEMA_VERSION);
  });
});
