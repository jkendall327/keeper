// @vitest-environment node
import { afterEach, beforeEach, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { readFile, readdir, unlink, writeFile } from "node:fs/promises";
import Database from "better-sqlite3";
import { backupHealth, recipientPath } from "../backup-health.ts";
import { decryptBackup, expiredBackups, initializeBackup, runBackup, testRecovery } from "../scheduled-backup.ts";
import { createKeeperArchive, readKeeperArchive } from "../keeper-archive.ts";
import { createFileBackedTestApp, multipartBody, type TestApp } from "./test-app.ts";

let test: TestApp;
let dir: string;
let output: string;
let key: string;
const now = new Date("2026-06-15T03:00:00Z");
const later = new Date("2026-06-16T03:00:00Z");
beforeEach(async () => {
  test = await createFileBackedTestApp(true);
  dir = dirname(test.mediaDir ?? "");
  output = join(dir, "encrypted");
  key = join(dir, "identity.txt");
  await initializeBackup(dir, key);
});
afterEach(async () => { await test.app.close(); await test.cleanup?.(); });

async function fixture() {
  const note = await test.db.createNote({ body: "local note with an attachment" });
  return test.db.storeMedia({ noteId: note.id, mimeType: "image/png", data: new Uint8Array([20, 30, 40]).buffer });
}
function restore(archive: Buffer) {
  const part = multipartBody({}, { field: "backup", filename: "test.zip", contentType: "application/zip", content: archive });
  return test.app.inject({ method: "POST", url: "/api/restore", headers: { "content-type": part.contentType }, payload: part.body });
}

it("round trips a WAL snapshot and media through age and a real restore and skips unchanged data", async () => {
  const media = await fixture();
  const first = await runBackup(dir, output, now);
  expect(await readdir(output)).toHaveLength(1);
  const encrypted = await readFile(first.file);
  expect(encrypted.toString("ascii", 0, 21)).toContain("age-encryption.org/v1");
  expect(encrypted.includes("local note with an attachment")).toBe(false);
  const archive = await decryptBackup(first.file, key);
  await testRecovery(archive, dir);
  expect(await runBackup(dir, output, later)).toEqual({ file: first.file, created: false });
  expect(await backupHealth(dir, later.getTime())).toMatchObject({ checkedAt: later.toISOString(), warning: null });
  expect((await backupHealth(dir, later.getTime() + 4 * 86400000))?.warning).toMatch(/three days/);
  await test.db.deleteMedia(media.id);
  await test.db.createNote({ body: "changed after backup" });
  expect((await restore(archive)).statusCode).toBe(200);
  expect(await test.db.getAllNotes()).toHaveLength(1);
  expect((await test.media.serveMedia(media.id))?.buffer).toEqual(Buffer.from([20, 30, 40]));
});

it("replaces damaged ciphertext, detects changed files and refuses a changed recipient", async () => {
  const media = await fixture();
  const first = await runBackup(dir, output, now);
  await writeFile(first.file, "damaged");
  await expect(decryptBackup(first.file, key)).rejects.toThrow();
  const second = await runBackup(dir, output, later);
  expect(second.created).toBe(true);
  await writeFile(join(dir, "media", media.filename), "new bytes");
  expect((await runBackup(dir, output, new Date("2026-06-17"))).created).toBe(true);
  await writeFile(recipientPath(dir), "wrong");
  await expect(runBackup(dir, output)).rejects.toThrow(/recipient/);
  expect((await backupHealth(dir))?.warning).toMatch(/failed/);
  await expect(initializeBackup(dir, key)).rejects.toThrow(/already configured/);
});

it("reports missing media without publishing, pruning or replacing the active library", async () => {
  const media = await fixture();
  const first = await runBackup(dir, output, now);
  const entries = readKeeperArchive(await decryptBackup(first.file, key));
  entries.delete("media/" + media.filename);
  const incomplete = createKeeperArchive([...entries].map(([path, data]) => ({ path, data })));
  await test.db.createNote({ body: "must survive" });
  expect((await restore(incomplete)).statusCode).toBe(400);
  expect(await test.db.getAllNotes()).toHaveLength(2);
  await unlink(join(dir, "media", media.filename));
  await expect(runBackup(dir, output, later)).rejects.toThrow(/missing/);
  expect(await readdir(output)).toHaveLength(1);
  expect((await backupHealth(dir, later.getTime()))?.warning).toMatch(/failed/);
  expect((await test.app.inject("/api/backup")).statusCode).toBe(500);
});

it("keeps media during DB-only restores and refuses a restore when a required file is missing", async () => {
  const media = await fixture();
  const zip = (await test.app.inject("/api/backup?includeMedia=false")).rawPayload;
  expect((await restore(zip)).statusCode).toBe(200);
  expect(await test.media.serveMedia(media.id)).not.toBeNull();
  await test.db.deleteMedia(media.id);
  expect((await restore(zip)).statusCode).toBe(400);
});

it("a persistent restore pause blocks phone uploads and downloads until the matching review", async () => {
  const mobile = test.mobile;
  if (mobile === undefined) throw new Error("Missing mobile test listener");
  await fixture();
  const zip = (await test.app.inject("/api/backup")).rawPayload;
  expect((await restore(zip)).statusCode).toBe(200);
  const paused = (await test.app.inject("/api/backup/status")).json<{ pausedRestore: string }>().pausedRestore;
  const snapshot = "/api/mobile/notes?version=2";
  expect((await mobile.inject(snapshot)).statusCode).toBe(503);
  expect((await mobile.inject({ url: "/api/mobile/edits/abc", method: "PUT", payload: {} })).statusCode).toBe(503);
  const db = new Database(join(dir, "keeper.sqlite3"), { readonly: true });
  try {
    expect(db.prepare("SELECT value FROM app_settings WHERE key='mobileRestorePause'").pluck().get()).toBe(paused);
  } finally { db.close(); }
  const resume = (id: string) => test.app.inject({ method: "POST", url: "/api/backup/resume", payload: { id } });
  expect((await resume("stale")).statusCode).toBe(409);
  expect((await mobile.inject(snapshot)).statusCode).toBe(503);
  expect((await resume(paused)).statusCode).toBe(200);
  expect((await mobile.inject(snapshot)).statusCode).toBe(200);
});

it("keeps the newest 14 days, 8 weeks and 12 months, leaving other files alone", () => {
  const names = Array.from({ length: 450 }, (_, i) => "mine-" +
    new Date(now.getTime() - i * 86400000).toISOString().replace(/[:.]/g, "-") + "-abcdabcdabcd.keeper.zip.age");
  const expired = expiredBackups([...names, "mine-random.zip", "theirs-2020-03-01T03-00-00-000Z-abcdabcdabcd.keeper.zip.age"], "mine-", now);
  const kept = names.filter(name => !expired.includes(name));
  expect(kept.slice(0, 14)).toEqual(names.slice(0, 14));
  expect(kept).toContain(names[43]);
  expect(new Set(kept.map(name => name.slice(5, 12))).size).toBe(12);
  expect(expired.length + kept.length).toBe(450);
  expect(kept.length).toBeLessThanOrEqual(34);
});
