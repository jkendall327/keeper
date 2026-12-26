import { TODO_IDS } from "./todos.ts";
import { containsUrl } from "../url-detect.ts";
import { isTodoTag, RevisionConflict, SIGHT_DURATION_MS, SIGHT_LIMIT, SightConflict, toNoteId } from "../types.ts";
import type {
  CreateNoteInput,
  KeeperDB,
  NewMedia,
  NoteId,
  NoteWithTags,
} from "../types.ts";
import { readAppSettings } from "./app-settings.ts";
import { ID_LIST, type KeeperDBContext } from "./context.ts";
import { rowNullableNumber, rowNumber, rowSqliteBool, rowString, rowToNote } from "./rows.ts";

export function createNoteMethods(ctx: KeeperDBContext): Pick<
  KeeperDB,
  | "createMobileNote"
  | "getMobileNotes"
  | "applyMobileEdit"
  | "createNote"
  | "getNote"
  | "getInSight"
  | "keepInSight"
  | "dismissFromSight"
  | "resolveNotes"
  | "getAllNotes"
  | "updateNote"
  | "deleteNote"
  | "deleteNotes"
  | "archiveNotes"
  | "archiveTaggedNotes"
  | "togglePinNote"
  | "toggleArchiveNote"
> {
  const { db, generateId, now, readNote, syncNoteLinks, withTagsBatch } = ctx;

  function requireNote(id: NoteId): NoteWithTags {
    const note = readNote(id);
    if (note === null) throw new Error(`Note not found: ${String(id)}`);
    return note;
  }

  // Always called inside the same transaction as creation or replacement.
  function keepInSight(id: NoteId, replaceId?: NoteId, autoExpire?: boolean, restoreExpiry?: number | null) {
    const time = Date.now();
    if (db.query("SELECT 1 FROM notes WHERE id = ? AND archived = 0 AND trashed = 0", [id]).length === 0) {
      throw new SightConflict("Note is no longer in the inbox");
    }
    db.run("DELETE FROM in_sight WHERE expires_at <= ?", [time]);
    const slots = db.query("SELECT note_id FROM in_sight");
    if (slots.length >= SIGHT_LIMIT && !slots.some(row => row["note_id"] === id)) {
      if (replaceId === undefined || !slots.some(row => row["note_id"] === replaceId)) {
        throw new SightConflict("In sight is full");
      }
      db.run("DELETE FROM in_sight WHERE note_id = ?", [replaceId]);
    }
    const timed = autoExpire ?? readAppSettings(db).sightAutoExpire;
    const expiresAt = restoreExpiry === undefined ? (timed ? time + SIGHT_DURATION_MS : null) : restoreExpiry;
    // A new rowid keeps renewals first regardless of whether they have a deadline.
    db.run("INSERT OR REPLACE INTO in_sight (note_id, expires_at) VALUES (?, ?)",
      [id, expiresAt]);
  }

  function writeText(note: NoteWithTags, title: string, body: string) {
    db.run("UPDATE notes SET title = ?, body = ?, has_links = ?, updated_at = ? WHERE id = ?",
      [title, body, Number(containsUrl(body)), now(), note.id]);
    if (body !== note.body) syncNoteLinks(note.id, body);
  }

  function insert(id: NoteId, input: CreateNoteInput, images: NewMedia[]): NoteWithTags {
    const title = input.title ?? "";
    const body = images.length === 0 ? input.body : [
      input.body,
      ...images.map(image => `![Image](media://${image.id})`),
    ].filter(part => part !== "").join("\n\n");
    const timestamp = now();
    const initialTagNames = Array.from(
      new Set((input.initialTagNames ?? []).map((name) => name.trim()).filter((name) => name !== "")),
    );

    return db.transaction(() => {
      db.run(
        `INSERT INTO notes (id, title, body, has_links, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, title, body, Number(containsUrl(body)), Number(input.pinned === true), timestamp, timestamp],
      );
      if (input.inSight === true) keepInSight(id, input.replaceSightId);

      for (const image of images) {
        db.run(
          "INSERT INTO media (id, note_id, mime_type, filename, created_at) VALUES (?, ?, ?, ?, ?)",
          [image.id, id, image.mime_type, image.filename, timestamp],
        );
      }

      for (const tagName of initialTagNames) {
        const tagId = ctx.ensureTag(tagName);
        db.run(
          "INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)",
          [id, tagId],
        );
      }
      syncNoteLinks(id, body);
      return requireNote(id);
    });
  }

  return {
    getInSight() {
      const rows = db.query(
        `SELECT n.*, s.expires_at FROM in_sight s CROSS JOIN notes n ON n.id = s.note_id
         WHERE s.expires_at IS NULL OR s.expires_at > ? ORDER BY s.rowid DESC`,
        [Date.now()],
      );
      return Promise.resolve(rows.map(row => ({
        ...rowToNote(row), expiresAt: rowNullableNumber(row, "expires_at"),
      })));
    },

    keepInSight(id, replaceId, autoExpire, restoreExpiry) {
      db.transaction(() => { keepInSight(id, replaceId, autoExpire, restoreExpiry); });
      return Promise.resolve();
    },

    dismissFromSight(id) {
      db.run("DELETE FROM in_sight WHERE note_id = ?", [id]);
      return Promise.resolve();
    },

    createNote(input, images = []) {
      return Promise.resolve(insert(toNoteId(generateId()), input, images));
    },

    createMobileNote(id, fingerprint, input, images) {
      return Promise.resolve(db.transaction(() => {
        const receipt = db.query("SELECT fingerprint FROM mobile_captures WHERE id = ?", [id])[0];
        if (receipt !== undefined) return receipt["fingerprint"] === fingerprint ? "duplicate" : "conflict";
        if (db.query("SELECT 1 FROM notes WHERE id = ?", [id]).length > 0) return "conflict";
        insert(id, input, images);
        db.run("INSERT INTO mobile_captures (id, fingerprint) VALUES (?, ?)", [id, fingerprint]);
        return "created";
      }));
    },

    applyMobileEdit(operation, fingerprint, base, next) {
      return Promise.resolve(db.transaction(() => {
        const receiptId = "edit/" + operation;
        const receipt = db.query("SELECT fingerprint FROM mobile_captures WHERE id = ?", [receiptId])[0];
        if (receipt !== undefined) return receipt["fingerprint"] === fingerprint ? "duplicate" : "conflict";
        const current = readNote(base.id);
        if (current?.trashed !== base.trashed) return "conflict";
        // Only merge independent changes. In particular a pin or a new tag never rewrites text.
        const titleChanged = base.title !== next.title;
        const bodyChanged = base.body !== next.body;
        const trashChanged = base.trashed !== next.trashed;
        if ((titleChanged && current.title !== base.title && current.title !== next.title) ||
            (bodyChanged && current.body !== base.body && current.body !== next.body) ||
            (trashChanged && (current.body !== base.body || current.title !== base.title))) return "conflict";
        const title = titleChanged ? next.title : current.title;
        const body = bodyChanged ? next.body : current.body;
        if (title !== current.title || body !== current.body) {
          writeText(current, title, body);
        }
        if (base.archived !== next.archived || base.pinned !== next.pinned || trashChanged) {
          db.run("UPDATE notes SET pinned = ?, archived = ?, trashed = ? WHERE id = ?", [
            Number(base.pinned === next.pinned ? current.pinned : next.pinned),
            Number(base.archived === next.archived ? current.archived : next.archived),
            Number(next.trashed), base.id,
          ]);
        }
        for (const tag of base.tags) {
          if (!next.tags.includes(tag)) db.run(
            "DELETE FROM note_tags WHERE note_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ?)",
            [base.id, tag]);
        }
        for (const tag of next.tags) {
          if (!base.tags.includes(tag)) db.run("INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)",
            [base.id, ctx.ensureTag(tag)]);
        }
        // The phone has one control for both. Archiving a TODO there completes it.
        if (!base.archived && next.archived && readNote(base.id)?.tags.some(isTodoTag) === true) {
          db.run(`UPDATE notes SET archived_before_completion = ?
            WHERE id = ? AND archived_before_completion IS NULL`, [Number(current.archived), base.id]);
        }
        db.run("INSERT INTO mobile_captures (id, fingerprint) VALUES (?, ?)", [receiptId, fingerprint]);
        return "applied";
      }));
    },

    getMobileNotes(includeTrash = false) {
      // One consistent snapshot including archived notes, without link previews or media bytes.
      const rows = db.query(
        `SELECT n.id, n.title, n.body, n.archived, n.pinned, n.updated_at, n.revision, n.trashed,
           (SELECT json_group_array(t.name) FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
            WHERE nt.note_id = n.id) AS tags
         FROM notes n WHERE n.trashed = 0 OR ? ORDER BY n.updated_at DESC, n.rowid DESC`, [Number(includeTrash)],
      );
      return Promise.resolve(rows.map(row => ({
        id: toNoteId(rowString(row, "id")),
        title: rowString(row, "title"),
        body: rowString(row, "body"),
        revision: rowNumber(row, "revision"),
        trashed: rowSqliteBool(row, "trashed"),
        archived: rowSqliteBool(row, "archived"),
        pinned: rowSqliteBool(row, "pinned"),
        updated_at: rowString(row, "updated_at"),
        tags: JSON.parse(rowString(row, "tags")) as string[],
      })));
    },

    getNote(id) {
      return Promise.resolve(readNote(id));
    },

    resolveNotes(ids) {
      const rows = db.query(`SELECT * FROM notes WHERE id IN ${ID_LIST}`, [JSON.stringify(ids)]);
      const byId = new Map(withTagsBatch(rows.map(rowToNote)).map(note => [note.id, note]));
      return Promise.resolve(ids.map(id => {
        const note = byId.get(id);
        return note === undefined ? { id, status: "missing", note: null } : { id, status: "found", note };
      }));
    },

    getAllNotes(): Promise<NoteWithTags[]> {
      const rows = db.query(
        "SELECT * FROM notes WHERE archived = 0 AND trashed = 0 ORDER BY pinned DESC, updated_at DESC, rowid DESC",
      );
      return Promise.resolve(withTagsBatch(rows.map(rowToNote)));
    },

    async updateNote(input) {
      return Promise.resolve(db.transaction(() => {
        const existing = readNote(input.id);
        if (input.revision !== undefined && input.revision !== existing?.revision) {
          throw new RevisionConflict(existing);
        }
        if (existing === null) throw new Error(`Note not found: ${String(input.id)}`);
        writeText(existing, input.title ?? existing.title, input.body ?? existing.body);
        return requireNote(input.id);
      }));
    },

    deleteNote(id) {
      db.run("DELETE FROM notes WHERE id = ?", [id]);
      return Promise.resolve();
    },

    deleteNotes(ids) {
      db.run(`DELETE FROM notes WHERE id IN ${ID_LIST}`, [JSON.stringify(ids)]);
      return Promise.resolve();
    },

    archiveNotes(ids, archived = true) {
      // Only reverse actual changes. A later explicit completion takes precedence over Undo.
      const rows = db.query(
        `UPDATE notes SET archived = ? WHERE id IN ${ID_LIST}
         AND archived <> ? AND archived_before_completion IS NULL RETURNING id`,
        [Number(archived), JSON.stringify(ids), Number(archived)],
      );
      return Promise.resolve(rows.map(row => toNoteId(rowString(row, "id"))));
    },

    archiveTaggedNotes() {
      const archivedRows = db.query(
        `UPDATE notes
         SET archived = 1
         WHERE archived = 0
           AND trashed = 0
           AND id NOT IN (${TODO_IDS})
           AND EXISTS (
             SELECT 1 FROM note_tags WHERE note_tags.note_id = notes.id
           )
         RETURNING id`,
      );
      const archivedIds = archivedRows.map(row => toNoteId(rowString(row, "id")));
      return Promise.resolve({ archivedNoteCount: archivedIds.length, archivedIds });
    },

    async togglePinNote(id) {
      return Promise.resolve(db.transaction(() => {
        const note = requireNote(id);
        db.run("UPDATE notes SET pinned = ? WHERE id = ?", [Number(!note.pinned), id]);
        return { ...note, pinned: !note.pinned };
      }));
    },

    async toggleArchiveNote(id) {
      return Promise.resolve(db.transaction(() => {
        const note = requireNote(id);
        db.run("UPDATE notes SET archived = ? WHERE id = ?", [Number(!note.archived), id]);
        return {
          ...note,
          archived: !note.archived,
          todoCompleted: false,
          reopenedTodo: note.todoCompleted === true,
        };
      }));
    },
  };
}
