import { toNoteId, type KeeperDB } from "../types.ts";
import type { KeeperDBContext } from "./context.ts";
import { rowNullableNumber, rowNumber, rowString, rowToNote } from "./rows.ts";

export const TODO_IDS = `SELECT nt.note_id FROM note_tags nt
  WHERE nt.tag_id IN (SELECT id FROM tags WHERE name = 'TODO' COLLATE NOCASE)`;

const ROTATION_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LIMIT = 3;

export function createTodoMethods(ctx: KeeperDBContext): Pick<KeeperDB, "getOpenTodos" | "getTodoPreview" | "updateTodo"> {
  const { db } = ctx;
  return {
    getOpenTodos() {
      const rows = db.query(
        `SELECT n.* FROM (SELECT DISTINCT note_id FROM (${TODO_IDS})) todo CROSS JOIN notes n ON n.id = todo.note_id
         WHERE n.archived_before_completion IS NULL AND n.trashed = 0
         ORDER BY n.archived, n.pinned DESC, n.updated_at DESC, n.rowid DESC`,
      );
      return Promise.resolve(ctx.withTagsBatch(rows.map(rowToNote)));
    },

    getTodoPreview(now) {
      // Read only task IDs and times. Fetch text for the three visible rows below.
      const rows = db.query(
        `SELECT n.id, r.due_at_utc_ms, s.until_ms
         FROM (SELECT DISTINCT note_id FROM (${TODO_IDS})) todo CROSS JOIN notes n ON n.id = todo.note_id
         LEFT JOIN reminders r ON r.note_id = n.id
         LEFT JOIN todo_snoozes s ON s.note_id = n.id
         WHERE n.archived_before_completion IS NULL AND n.trashed = 0
         ORDER BY r.due_at_utc_ms IS NULL, r.due_at_utc_ms, n.rowid DESC`,
      );
      const eligible = rows.filter(row => row["until_ms"] === null || rowNumber(row, "until_ms") <= now);
      const next = eligible.findIndex(row =>
        row["due_at_utc_ms"] === null || rowNumber(row, "due_at_utc_ms") > now + DAY_MS);
      // Even a backlog of overdue tasks must leave space for other work.
      const fixed = Math.min(LIMIT - 1, next < 0 ? eligible.length : next);
      const visible = eligible.slice(0, Math.min(LIMIT, fixed));
      const remaining = eligible.length - fixed;
      // Keep a stable window across tabs. Short lists need no rotation.
      const offset = eligible.length > LIMIT && remaining > 0 ? Math.floor(now / ROTATION_MS) % remaining : 0;
      for (let i = 0; i < remaining && visible.length < LIMIT; i++) {
        const row = eligible[fixed + (offset + i) % remaining];
        if (row !== undefined) visible.push(row);
      }
      const items = visible.map(row => {
        const id = toNoteId(rowString(row, "id"));
        const note = db.query("SELECT substr(title, 1, 160) AS title, substr(body, 1, 320) AS body FROM notes WHERE id = ?", [id])[0];
        if (note === undefined) throw new Error("Missing TODO note");
        const title = rowString(note, "title").trim();
        const body = rowString(note, "body").replace(/!\[[^\]]*\]\([^)]+\)/g, "").trim();
        return {
          id,
          label: title !== "" ? title : body === "" ? "Image" : body.split("\n")[0] ?? body,
          dueAt: rowNullableNumber(row, "due_at_utc_ms"),
        };
      });
      return Promise.resolve({ total: rows.length, items });
    },

    updateTodo(id, change) {
      // A stale tab must never archive a note that is no longer a task.
      const updated = db.transaction(() => {
        const note = db.query(`SELECT archived_before_completion FROM notes WHERE id = ? AND trashed = 0 AND id IN (${TODO_IDS})`, [id])[0];
        if (note === undefined) return false;
        if ("completed" in change) {
          if (change.completed) {
            if (note["archived_before_completion"] !== null) return false;
            db.run("UPDATE notes SET archived_before_completion = archived, archived = 1 WHERE id = ?", [id]);
          } else {
            if (note["archived_before_completion"] === null) return false;
            db.run("UPDATE notes SET archived = archived_before_completion, archived_before_completion = NULL WHERE id = ?", [id]);
          }
        } else if (note["archived_before_completion"] !== null) {
          return false;
        } else if (change.snoozedUntil === null) {
          db.run("DELETE FROM todo_snoozes WHERE note_id = ?", [id]);
        } else {
          db.run("INSERT OR REPLACE INTO todo_snoozes (note_id, until_ms) VALUES (?, ?)", [id, change.snoozedUntil]);
        }
        return true;
      });
      return Promise.resolve(updated);
    },
  };
}
