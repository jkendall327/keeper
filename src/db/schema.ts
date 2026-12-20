export const NOTES_FTS_UPDATE_TRIGGER_SQL = `
CREATE TRIGGER IF NOT EXISTS notes_fts_update
AFTER UPDATE OF title, body ON notes
WHEN OLD.title IS NOT NEW.title OR OLD.body IS NOT NEW.body
BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.body);
  INSERT INTO notes_fts(rowid, title, body)
  VALUES (NEW.rowid, NEW.title, NEW.body);
END;
`;

export const SIGHT_SCHEMA_SQL = `
-- Only the small set on the new tab page needs expiry lookups.
CREATE TABLE IF NOT EXISTS in_sight (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  expires_at INTEGER
);

CREATE TRIGGER IF NOT EXISTS dismiss_in_sight
AFTER UPDATE OF archived, trashed ON notes
WHEN NEW.archived = 1 OR NEW.trashed = 1
BEGIN
  DELETE FROM in_sight WHERE note_id = NEW.id;
END;
`;

export const SCHEMA_SQL = `
-- Notes
CREATE TABLE IF NOT EXISTS notes (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  has_links  INTEGER NOT NULL DEFAULT 0,
  pinned     INTEGER NOT NULL DEFAULT 0,
  archived   INTEGER NOT NULL DEFAULT 0,
  trashed    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  revision INTEGER NOT NULL DEFAULT 1
);

-- Keep a receipt after deletion so a lost upload acknowledgement cannot resurrect a note.
CREATE TABLE IF NOT EXISTS mobile_captures (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_has_links ON notes(has_links);
CREATE INDEX IF NOT EXISTS idx_notes_created_at ON notes(created_at);
CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(pinned);
CREATE INDEX IF NOT EXISTS idx_notes_archived ON notes(archived);
CREATE INDEX IF NOT EXISTS idx_notes_trashed ON notes(trashed);

-- FTS5 full-text search (external content, synced via triggers)
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title,
  body,
  content='notes',
  content_rowid='rowid'
);

-- FTS5 sync triggers
CREATE TRIGGER IF NOT EXISTS notes_fts_insert AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, body)
  VALUES (NEW.rowid, NEW.title, NEW.body);
END;

${NOTES_FTS_UPDATE_TRIGGER_SQL}

CREATE TRIGGER IF NOT EXISTS notes_fts_delete AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.body);
END;

-- Tags
CREATE TABLE IF NOT EXISTS tags (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  icon TEXT DEFAULT NULL
);

-- Note–Tag junction
CREATE TABLE IF NOT EXISTS note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_note_tags_tag_id_note_id ON note_tags(tag_id, note_id);

CREATE TABLE IF NOT EXISTS todo_snoozes (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  until_ms INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS clear_todo_snooze
AFTER UPDATE OF archived, trashed ON notes
WHEN NEW.archived = 1 OR NEW.trashed = 1
BEGIN
  DELETE FROM todo_snoozes WHERE note_id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS untag_todo
AFTER DELETE ON note_tags
WHEN OLD.tag_id IN (SELECT id FROM tags WHERE name = 'TODO' COLLATE NOCASE)
BEGIN
  DELETE FROM todo_snoozes WHERE note_id = OLD.note_id;
END;

-- Media
CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  mime_type  TEXT NOT NULL,
  filename   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_media_note_id ON media(note_id);

${SIGHT_SCHEMA_SQL}

-- Fixed-instant reminders
CREATE TABLE IF NOT EXISTS reminders (
  id                         TEXT PRIMARY KEY,
  note_id                    TEXT NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
  due_at_utc_ms              INTEGER NOT NULL,
  scheduled_time_zone        TEXT NOT NULL,
  scheduled_local            TEXT NOT NULL,
  surfaced_at_utc_ms         INTEGER,
  acknowledged_at_utc_ms     INTEGER,
  created_at                 TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at                 TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reminders_due_at_utc_ms
ON reminders(due_at_utc_ms);

CREATE INDEX IF NOT EXISTS idx_reminders_unsurfaced_due_at_utc_ms
ON reminders(due_at_utc_ms)
WHERE surfaced_at_utc_ms IS NULL;

-- Link metadata
CREATE TABLE IF NOT EXISTS note_links (
  note_id   TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  url       TEXT NOT NULL,
  position  INTEGER NOT NULL,
  PRIMARY KEY (note_id, url),
  UNIQUE (note_id, position)
);

CREATE INDEX IF NOT EXISTS idx_note_links_url ON note_links(url);
CREATE INDEX IF NOT EXISTS idx_note_links_note_position ON note_links(note_id, position);

CREATE TABLE IF NOT EXISTS link_metadata (
  url            TEXT PRIMARY KEY,
  image_url      TEXT,
  image_alt      TEXT,
  image_width    INTEGER,
  image_height   INTEGER,
  title          TEXT,
  site_name      TEXT,
  canonical_url  TEXT,
  type           TEXT,
  status         TEXT NOT NULL CHECK (status IN ('found', 'missing', 'error')),
  failure_reason TEXT,
  fetched_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS link_metadata_jobs (
  url         TEXT PRIMARY KEY,
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_error  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_link_metadata_jobs_next_run_at ON link_metadata_jobs(next_run_at);

-- URL autotag rules
CREATE TABLE IF NOT EXISTS auto_tag_rules (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auto_tag_rule_tags (
  rule_id  INTEGER NOT NULL REFERENCES auto_tag_rules(id) ON DELETE CASCADE,
  tag_name TEXT NOT NULL,
  PRIMARY KEY (rule_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_auto_tag_rule_tags_rule_id ON auto_tag_rule_tags(rule_id);

-- App settings
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;
