import { toNoteId, type KeeperDB } from "../types.ts";
import type { KeeperDBContext } from "./context.ts";
import { rowString } from "./rows.ts";

export function createMediaMethods({ db }: KeeperDBContext): Pick<
  KeeperDB,
  "storeMedia" | "getMedia" | "deleteMedia" | "getMediaForNote"
> {
  // The files live outside SQLite. The server attaches its media handler here.
  const unavailable = () => Promise.reject(new Error("No media directory is attached to this database"));

  return {
    storeMedia: unavailable,
    getMedia: unavailable,
    deleteMedia: unavailable,

    getMediaForNote(noteId) {
      const rows = db.query(
        "SELECT * FROM media WHERE note_id = ? ORDER BY created_at",
        [noteId],
      );
      return Promise.resolve(rows.map((r) => ({
        id: rowString(r, "id"),
        note_id: toNoteId(rowString(r, "note_id")),
        mime_type: rowString(r, "mime_type"),
        filename: rowString(r, "filename"),
        created_at: rowString(r, "created_at"),
      })));
    },
  };
}
