import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Media, NewMedia, NoteId, StoreMediaInput } from "../src/db/types.ts";
import type { SqliteDb } from "../src/db/sqlite-db.ts";
import { formatSqliteTimestamp } from "../src/db/timestamps.ts";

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
  deleteNoteWithMedia(noteId: NoteId): Promise<void>;
  deleteNotesWithMedia(noteIds: NoteId[]): Promise<void>;
}

export function bufferToArrayBuffer(buffer: Buffer): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(arrayBuffer).set(buffer);
  return arrayBuffer;
}

export async function createMediaHandler(
  mediaDir: string,
  db: SqliteDb,
  baseDeleteNote: (id: NoteId) => Promise<void>,
  baseDeleteNotes: (ids: NoteId[]) => Promise<void>,
): Promise<MediaHandler> {
  await mkdir(mediaDir, { recursive: true });

  async function unlinkMediaFiles(filenames: string[]): Promise<void> {
    for (const filename of filenames) {
      try {
        await unlink(join(mediaDir, filename));
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
  }

  async function stageImage(mimeType: string, data: Buffer): Promise<StagedMedia> {
    const id = randomUUID();
    const filename = `${id}.${mimeToExt(mimeType)}`;
    const discard = () => unlinkMediaFiles([filename]);
    try {
      await writeFile(join(mediaDir, filename), data);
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
      const rows = db.query(
        "SELECT filename, mime_type FROM media WHERE id = ?",
        [id],
      );
      const row = rows[0];
      if (row === undefined) return null;

      const filename = row["filename"] as string;
      const mimeType = row["mime_type"] as string;

      try {
        const buffer = await readFile(join(mediaDir, filename));
        return { buffer, mimeType };
      } catch {
        return null;
      }
    },

    async deleteMedia(id: string) {
      const rows = db.query("SELECT filename FROM media WHERE id = ?", [id]);
      const row = rows[0];
      if (row !== undefined) {
        try {
          await unlink(join(mediaDir, row["filename"] as string));
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
      db.run("DELETE FROM media WHERE id = ?", [id]);
    },

    async deleteNoteWithMedia(noteId: NoteId) {
      const rows = db.query(
        "SELECT filename FROM media WHERE note_id = ?",
        [noteId],
      );
      const filenames = rows.map((m) => m["filename"] as string);

      await baseDeleteNote(noteId);
      await unlinkMediaFiles(filenames);
    },

    async deleteNotesWithMedia(noteIds: NoteId[]) {
      if (noteIds.length === 0) return;

      const placeholders = noteIds.map(() => "?").join(",");
      const rows = db.query(
        `SELECT filename FROM media WHERE note_id IN (${placeholders})`,
        noteIds,
      );
      const filenames = rows.map((m) => m["filename"] as string);

      await baseDeleteNotes(noteIds);
      await unlinkMediaFiles(filenames);
    },
  };
}
