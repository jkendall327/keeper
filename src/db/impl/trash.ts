import type { KeeperDB, NoteId } from "../types.ts";
import { ID_LIST, type KeeperDBContext } from "./context.ts";
import { rowToNote } from "./rows.ts";

export function createTrashMethods({ db, withTagsBatch }: KeeperDBContext): Pick<
  KeeperDB,
  "trashNote" | "trashNotes" | "restoreNote" | "restoreNotes" | "getTrashedNotes"
> {
  function setTrashed(ids: NoteId[], trashed: boolean): Promise<void> {
    db.run(`UPDATE notes SET trashed = ? WHERE id IN ${ID_LIST}`, [Number(trashed), JSON.stringify(ids)]);
    return Promise.resolve();
  }

  return {
    trashNote: (id) => setTrashed([id], true),
    trashNotes: (ids) => setTrashed(ids, true),
    restoreNote: (id) => setTrashed([id], false),
    restoreNotes: (ids) => setTrashed(ids, false),

    getTrashedNotes() {
      const rows = db.query(
        "SELECT * FROM notes WHERE trashed = 1 ORDER BY updated_at DESC, rowid DESC",
      );
      return Promise.resolve(withTagsBatch(rows.map(rowToNote)));
    },
  };
}
