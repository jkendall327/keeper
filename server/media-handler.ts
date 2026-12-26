import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Media, NewMedia, NoteId, StoreMediaInput } from "../src/db/types.ts";
import type { SqliteDb } from "../src/db/sqlite-db.ts";
import { formatSqliteTimestamp } from "../src/db/timestamps.ts";
import { ID_LIST } from "../src/db/impl/context.ts";
import { rowString } from "../src/db/impl/rows.ts";

function mimeToExt(mime: string): string {
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "video/mp4": "mp4",
    "application/pdf": "pdf",
  };
  return map[mime] ?? "bin";
}

export interface StagedMedia {
  image: NewMedia;
  discard(): Promise<void>;
}

export interface MediaHandler {
  stageImage(mimeType: string, data: Buffer): Promise<StagedMedia>;
  storeMedia(input: StoreMediaInput): Promise<Media>;
  serveMedia(
    id: string,
  ): Promise<{ buffer: Buffer; mimeType: string } | null>;
  deleteMedia(id: string): Promise<void>;
  deleteNotesWithMedia(noteIds: NoteId[]): Promise<void>;
}

export function bufferToArrayBuffer(buffer: Buffer): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(arrayBuffer).set(buffer);
  return arrayBuffer;
}

export async function createMediaHandler(mediaDir: string, db: SqliteDb): Promise<MediaHandler> {
  await mkdir(mediaDir, { recursive: true });

  // Always remove the rows first. A stray file is harmless, but a row without its
  // file makes every backup fail.
  async function unlinkMediaFiles(filenames: string[]): Promise<void> {
    const errors: unknown[] = [];
    for (const filename of filenames) {
      try {
        await unlink(join(mediaDir, filename));
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") errors.push(err);
      }
    }
    if (errors.length > 0) throw errors[0];
  }

  // Saving a conflicting edit as a copy makes two notes refer to one attachment.
  // When its owner goes, hand the file to another note that still shows it.
  function deleteNoteRows(noteIds: NoteId[]): string[] {
    const ids = JSON.stringify(noteIds);
    return db.transaction(() => {
      const media = db.query(`SELECT id, filename FROM media WHERE note_id IN ${ID_LIST}`, [ids]);
      const heirs = new Map<string, string>();
      if (media.length > 0) {
        const notes = db.query(
          `SELECT id, body FROM notes WHERE instr(body, 'media://') > 0 AND id NOT IN ${ID_LIST}
           ORDER BY trashed DESC`, [ids]);
        for (const note of notes) {
          for (const [, mediaId] of rowString(note, "body").matchAll(/media:\/\/([\w-]+)/g)) {
            if (mediaId !== undefined) heirs.set(mediaId, rowString(note, "id"));
          }
        }
      }
      const orphans: string[] = [];
      for (const row of media) {
        const id = rowString(row, "id");
        const heir = heirs.get(id);
        if (heir === undefined) orphans.push(rowString(row, "filename"));
        else db.run("UPDATE media SET note_id = ? WHERE id = ?", [heir, id]);
      }
      db.run(`DELETE FROM notes WHERE id IN ${ID_LIST}`, [ids]);
      return orphans;
    });
  }

  async function stageImage(mimeType: string, data: Buffer): Promise<StagedMedia> {
    const id = randomUUID();
    const filename = `${id}.${mimeToExt(mimeType)}`;
    const discard = () => unlinkMediaFiles([filename]);
    try {
      await writeFile(join(mediaDir, filename), data, { flush: true });
    } catch (error) {
      await discard();
      throw error;
    }
    return { image: { id, filename, mime_type: mimeType }, discard };
  }

  return {
    stageImage,
    async storeMedia(input: StoreMediaInput): Promise<Media> {
      const staged = await stageImage(input.mimeType, Buffer.from(input.data));
      const { id, filename } = staged.image;

      const now = formatSqliteTimestamp();

      try {
        db.run(
          `INSERT INTO media (id, note_id, mime_type, filename, created_at)
          VALUES (?, ?, ?, ?, ?)`,
          [id, input.noteId, input.mimeType, filename, now],
        );
      } catch (err: unknown) {
        await staged.discard();
        throw err;
      }

      return {
        id,
        note_id: input.noteId,
        mime_type: input.mimeType,
        filename,
        created_at: now,
      };
    },

    async serveMedia(id: string) {
      const row = db.query("SELECT filename, mime_type FROM media WHERE id = ?", [id])[0];
      if (row === undefined) return null;

      try {
        const buffer = await readFile(join(mediaDir, rowString(row, "filename")));
        return { buffer, mimeType: rowString(row, "mime_type") };
      } catch {
        return null;
      }
    },

    async deleteMedia(id: string) {
      const rows = db.query("DELETE FROM media WHERE id = ? RETURNING filename", [id]);
      await unlinkMediaFiles(rows.map(row => rowString(row, "filename")));
    },

    async deleteNotesWithMedia(noteIds: NoteId[]) {
      await unlinkMediaFiles(deleteNoteRows(noteIds));
    },
  };
}
