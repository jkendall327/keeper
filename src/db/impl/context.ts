import type { SqliteDb } from "../sqlite-db.ts";
import { toNoteId, TODO_TAG } from "../types.ts";
import { extractUrls } from "../url-detect.ts";
import type { LinkMetadata, Note, NoteId, NoteWithTags, Tag } from "../types.ts";
import { rowNumber, rowString, rowToLinkMetadata, rowToNote, rowToTag } from "./rows.ts";

/** Dependencies injected into the DB implementation */
export interface KeeperDBDeps {
  db: SqliteDb;
  generateId: () => string;
  now: () => string;
}

export interface KeeperDBContext extends KeeperDBDeps {
  ensureTag: (tagName: string) => number;
  readNote: (id: NoteId) => NoteWithTags | null;
  syncNoteLinks: (noteId: NoteId, body: string) => void;
  withTagsBatch: (notes: Note[]) => NoteWithTags[];
}

// Bind a list as one JSON value. The statement stays the same for any length,
// so it can be reused and isn't subject to SQLite's limit on variables.
export const ID_LIST = "(SELECT value FROM json_each(?))";

export function createKeeperDBContext(deps: KeeperDBDeps): KeeperDBContext {
  const { db } = deps;

  function syncNoteLinks(noteId: NoteId, body: string): void {
    db.run("DELETE FROM note_links WHERE note_id = ?", [noteId]);
    [...new Set(extractUrls(body))].forEach((url, index) => {
      db.run(
        "INSERT INTO note_links (note_id, url, position) VALUES (?, ?, ?)",
        [noteId, url, index],
      );
    });
  }

  function ensureTag(name: string): number {
    let tagName = name.trim();
    if (tagName === "") throw new Error("Tag name is required");
    if (tagName.toUpperCase() === TODO_TAG) {
      const existing = db.query("SELECT id FROM tags WHERE name = ? COLLATE NOCASE", [TODO_TAG])[0];
      if (existing !== undefined) return rowNumber(existing, "id");
      tagName = TODO_TAG;
    }
    db.run("INSERT OR IGNORE INTO tags (name) VALUES (?)", [tagName]);
    const tagRow = db.query("SELECT id FROM tags WHERE name = ?", [tagName])[0];
    if (tagRow === undefined)
      throw new Error("Unreachable: tag must exist after INSERT OR IGNORE");
    return rowNumber(tagRow, "id");
  }

  function groupByNote<T>(sql: string, ids: string, read: (row: ReturnType<SqliteDb["query"]>[number]) => T) {
    const groups = new Map<NoteId, T[]>();
    for (const row of db.query(sql, [ids])) {
      const noteId = toNoteId(rowString(row, "note_id"));
      const group = groups.get(noteId);
      if (group === undefined) groups.set(noteId, [read(row)]);
      else group.push(read(row));
    }
    return groups;
  }

  function withTagsBatch(notes: Note[]): NoteWithTags[] {
    if (notes.length === 0) return [];
    const ids = JSON.stringify(notes.map(note => note.id));
    const tags = groupByNote<Tag>(
      `SELECT nt.note_id, t.id, t.name, t.icon FROM note_tags nt
       JOIN tags t ON t.id = nt.tag_id
       WHERE nt.note_id IN ${ID_LIST}
       ORDER BY nt.note_id, nt.tag_id`, ids, rowToTag);
    const metadata = groupByNote<LinkMetadata>(
      `SELECT nl.note_id, lm.*
       FROM note_links nl
       JOIN link_metadata lm ON lm.url = nl.url
       WHERE nl.note_id IN ${ID_LIST}
       ORDER BY nl.note_id, nl.position`, ids, rowToLinkMetadata);
    return notes.map(note => ({
      ...note,
      tags: tags.get(note.id) ?? [],
      link_metadata: metadata.get(note.id) ?? [],
    }));
  }

  function readNote(id: NoteId): NoteWithTags | null {
    return withTagsBatch(db.query("SELECT * FROM notes WHERE id = ?", [id]).map(rowToNote))[0] ?? null;
  }

  return { ...deps, ensureTag, readNote, syncNoteLinks, withTagsBatch };
}
