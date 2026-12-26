import Fastify, { type FastifyInstance } from "fastify";
import fastifyMultipart from "@fastify/multipart";
import { mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { registerRoutes } from "../routes.ts";
import { createTestDb } from "../../src/db/__tests__/test-db.ts";
import type { KeeperDB } from "../../src/db/types.ts";
import type { SqliteDb } from "../../src/db/sqlite-db.ts";
import type { MediaHandler } from "../media-handler.ts";
import { attachMedia, openLibrary } from "../library.ts";

// The system temporary directory is often held in memory. Use the disk instead.
export function createTestDir(): string {
  const parent = join(import.meta.dirname, "..", "..", ".scratch", "tests");
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, "keeper-"));
}

export interface TestApp {
  mobile?: FastifyInstance;
  app: FastifyInstance;
  db: KeeperDB;
  sqlDb: SqliteDb;
  media: MediaHandler;
  mediaDir: string;
  cleanup?: () => Promise<void>;
}

// Short IDs, and timestamps one second apart from 2025-01-15 12:00:00.
function predictable() {
  let id = 0;
  let seconds = 0;
  return {
    generateId: () => `test-id-${String(++id)}`,
    now: () => new Date(Date.UTC(2025, 0, 15, 12, 0, seconds++)).toISOString().slice(0, 19).replace("T", " "),
  };
}

export async function createTestApp(): Promise<TestApp> {
  const app = Fastify();
  await app.register(fastifyMultipart);
  const dir = createTestDir();
  const mediaDir = join(dir, "media");
  const sqlDb = createTestDb();
  const { db, media } = await attachMedia({ db: sqlDb, ...predictable() }, mediaDir);
  registerRoutes(app, db, media);
  await app.ready();
  return {
    app, db, sqlDb, media, mediaDir,
    cleanup: async () => {
      sqlDb.close?.();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export async function createFileBackedTestApp(withMobile = false): Promise<TestApp> {
  const app = Fastify();
  await app.register(fastifyMultipart);
  const dir = createTestDir();
  const { adapter, db, media, mediaDir, backup, system } = await openLibrary(dir, predictable());
  const mobile = withMobile ? Fastify() : undefined;
  registerRoutes(app, db, media, backup, system, mobile);
  await app.ready();
  return {
    app, db, sqlDb: adapter, media, mediaDir,
    ...(mobile === undefined ? {} : { mobile }),
    cleanup: async () => {
      await mobile?.close();
      adapter.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export function multipartBody(fields: Record<string, string>, file: { field: string; filename: string; contentType: string; content: string | Buffer }) {
  const boundary = "----keeper-test-boundary";
  const chunks: Buffer[] = [];

  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ));
  }

  chunks.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
  ));
  chunks.push(Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content));
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
