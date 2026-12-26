import { isTodoTag, toNoteId, TODO_TAG, type KeeperDB } from "../types.ts";
import { ID_LIST, type KeeperDBContext } from "./context.ts";
import { rowNumber, rowNullableNumber, rowString, rowToTag } from "./rows.ts";

export function createTagMethods({ db, ensureTag, readNote }: KeeperDBContext): Pick<
  KeeperDB,
  | "addTag"
  | "removeTag"
  | "addTagToNotes"
  | "removeTagFromNotes"
  | "getPopularTagSuggestions"
  | "renameTag"
  | "updateTagIcon"
  | "deleteTag"
  | "restoreTag"
  | "getAllTags"
> {
  function findTag(name: string): number | null {
    const row = db.query("SELECT id FROM tags WHERE name = ?", [name])[0];
    return row === undefined ? null : rowNumber(row, "id");
  }

  // Renaming or deleting the tag itself can bypass the note_tags deletion trigger.
  function clearTodoState(tagId: number) {
    const tasks = "SELECT note_id FROM note_tags WHERE tag_id = ?";
    db.run(`DELETE FROM todo_snoozes WHERE note_id IN (${tasks})`, [tagId]);
    db.run(`UPDATE notes SET archived_before_completion = NULL WHERE id IN (${tasks})`, [tagId]);
  }

  return {
    async addTag(noteId, tagName) {
      return Promise.resolve(db.transaction(() => {
        if (readNote(noteId) === null) throw new Error(`Note not found: ${String(noteId)}`);
        db.run("INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)", [noteId, ensureTag(tagName)]);
        const note = readNote(noteId);
        if (note === null) throw new Error("Unreachable: note exists");
        return note;
      }));
    },

    async removeTag(noteId, tagName) {
      db.run(
        "DELETE FROM note_tags WHERE note_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ?)",
        [noteId, tagName],
      );
      const note = readNote(noteId);
      if (note === null) throw new Error(`Note not found: ${String(noteId)}`);
      return Promise.resolve(note);
    },

    addTagToNotes(noteIds, tagName) {
      if (noteIds.length === 0) return Promise.resolve();
      db.transaction(() => {
        db.run(
          "INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT value, ? FROM json_each(?)",
          [ensureTag(tagName), JSON.stringify(noteIds)],
        );
      });
      return Promise.resolve();
    },

    removeTagFromNotes(noteIds, tagName) {
      db.run(
        `DELETE FROM note_tags WHERE tag_id = (SELECT id FROM tags WHERE name = ?) AND note_id IN ${ID_LIST}`,
        [tagName, JSON.stringify(noteIds)],
      );
      return Promise.resolve();
    },

    getPopularTagSuggestions(noteId, limit) {
      const rows = db.query(
        `SELECT t.id, t.name, t.icon, COUNT(nt.note_id) AS note_count
         FROM tags t
         JOIN note_tags nt ON nt.tag_id = t.id
         JOIN notes n ON n.id = nt.note_id
         WHERE n.trashed = 0
           AND t.id NOT IN (
             SELECT tag_id FROM note_tags WHERE note_id = ?
           )
         GROUP BY t.id, t.name, t.icon
         ORDER BY note_count DESC, t.name ASC
         LIMIT ?`,
        [noteId, limit],
      );
      return Promise.resolve(rows.map(rowToTag));
    },

    renameTag(oldName, name) {
      const newName = name.trim();
      if (newName === "") throw new Error("Tag name is required");
      if (oldName === newName) return Promise.resolve();

      db.transaction(() => {
        const oldId = findTag(oldName);
        const existingId = findTag(newName);
        if (oldId !== null && oldName.toUpperCase() === TODO_TAG && newName.toUpperCase() !== TODO_TAG) {
          clearTodoState(oldId);
        }
        if (existingId === null) {
          db.run("UPDATE tags SET name = ? WHERE id = ?", [newName, oldId]);
        } else if (oldId !== null) {
          db.run("UPDATE OR IGNORE note_tags SET tag_id = ? WHERE tag_id = ?", [existingId, oldId]);
          db.run("DELETE FROM note_tags WHERE tag_id = ?", [oldId]);
          db.run("DELETE FROM tags WHERE id = ?", [oldId]);
        }
        db.run(
          "UPDATE OR IGNORE auto_tag_rule_tags SET tag_name = ? WHERE tag_name = ?",
          [newName, oldName],
        );
        db.run("DELETE FROM auto_tag_rule_tags WHERE tag_name = ?", [oldName]);
      });
      return Promise.resolve();
    },

    updateTagIcon(tagId, icon) {
      db.run("UPDATE tags SET icon = ? WHERE id = ?", [icon, tagId]);
      return Promise.resolve();
    },

    deleteTag(tagId) {
      return Promise.resolve(db.transaction(() => {
        const row = db.query("SELECT id, name, icon FROM tags WHERE id = ?", [tagId])[0];
        if (row === undefined) return null;
        const tag = rowToTag(row);
        const noteIds = db.query("SELECT note_id FROM note_tags WHERE tag_id = ?", [tagId])
          .map(item => toNoteId(rowString(item, "note_id")));
        const todos = !isTodoTag(tag) ? [] : db.query(
          `SELECT n.id, n.archived_before_completion, s.until_ms
           FROM note_tags nt
           JOIN notes n ON n.id = nt.note_id
           LEFT JOIN todo_snoozes s ON s.note_id = n.id
           WHERE nt.tag_id = ? AND (n.archived_before_completion IS NOT NULL OR s.until_ms IS NOT NULL)`,
          [tagId],
        ).map(item => ({
          id: toNoteId(rowString(item, "id")),
          snoozedUntil: rowNullableNumber(item, "until_ms"),
          archivedBefore: rowNullableNumber(item, "archived_before_completion"),
        }));
        if (isTodoTag(tag)) clearTodoState(tagId);
        db.run("DELETE FROM tags WHERE id = ?", [tagId]);
        return { ...tag, noteIds, todos };
      }));
    },

    restoreTag({ id, name, icon, noteIds, todos }) {
      db.transaction(() => {
        // The name may be in use again. Join that tag instead of replacing it.
        const sameName = isTodoTag({ name }) ? "name = ? COLLATE NOCASE" : "name = ?";
        if (db.query(`SELECT 1 FROM tags WHERE id = ? OR ${sameName}`, [id, name]).length === 0) {
          db.run("INSERT INTO tags (id, name, icon) VALUES (?, ?, ?)", [id, name, icon]);
        }
        // Notes may have been deleted for good since.
        db.run(
          `INSERT OR IGNORE INTO note_tags (note_id, tag_id) SELECT id, ? FROM notes WHERE id IN ${ID_LIST}`,
          [ensureTag(name), JSON.stringify(noteIds)],
        );
        if (todos.length === 0) return;
        const states = JSON.stringify(todos);
        db.run(
          `INSERT OR IGNORE INTO todo_snoozes (note_id, until_ms)
           SELECT n.id, json_extract(value, '$.snoozedUntil')
           FROM json_each(?) JOIN notes n ON n.id = json_extract(value, '$.id')
           WHERE json_extract(value, '$.snoozedUntil') IS NOT NULL`,
          [states],
        );
        // A note unarchived since then has been reopened.
        db.run(
          `UPDATE notes SET archived_before_completion = json_extract(value, '$.archivedBefore')
           FROM json_each(?)
           WHERE notes.id = json_extract(value, '$.id') AND notes.archived = 1
             AND notes.archived_before_completion IS NULL`,
          [states],
        );
      });
      return Promise.resolve();
    },

    getAllTags() {
      const rows = db.query("SELECT id, name, icon FROM tags ORDER BY name");
      return Promise.resolve(rows.map(rowToTag));
    },
  };
}
