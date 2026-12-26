import { afterEach, beforeEach, expect, it } from "vitest";
import * as fc from "fast-check";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createKeeperArchive, readKeeperArchive } from "../keeper-archive.ts";
import { createBackupService, type BackupService } from "../backup-service.ts";
import type { ServerSqliteAdapter } from "../sqlite-adapter.ts";
import { createFileBackedTestApp, type TestApp } from "./test-app.ts";

let test: TestApp;
let service: BackupService;

beforeEach(async () => {
  test = await createFileBackedTestApp();
  const db = test.sqlDb as ServerSqliteAdapter;
  service = createBackupService({ dataDir: dirname(test.mediaDir), mediaDir: test.mediaDir, db });
});
afterEach(async () => {
  await test.app.close();
  await test.cleanup?.();
});

/** Every row and file that a user would miss. */
async function contents() {
  const tables = test.sqlDb.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'notes_fts%' ORDER BY name");
  const files = (await readdir(test.mediaDir)).sort();
  return {
    rows: Object.fromEntries(tables.map(({ name }) => [String(name), test.sqlDb.query(`SELECT rowid, * FROM "${String(name)}" ORDER BY rowid`)])),
    files: await Promise.all(files.map(async file => [file, (await readFile(join(test.mediaDir, file))).toString("hex")])),
  };
}

const edit = fc.oneof(
  fc.record({ op: fc.constant("create" as const), title: fc.string(), body: fc.string({ unit: "grapheme" }), tag: fc.constantFrom("TODO", "home", "work") }),
  fc.record({ op: fc.constant("image" as const), index: fc.nat(), data: fc.uint8Array({ minLength: 1, maxLength: 50 }) }),
  fc.record({ op: fc.constantFrom("trash" as const, "archive" as const, "delete" as const, "pin" as const), index: fc.nat() }),
);
type Edit = typeof edit extends fc.Arbitrary<infer T> ? T : never;

async function apply(edits: Edit[]) {
  const { db } = test;
  for (const step of edits) {
    if (step.op === "create") {
      await db.createNote({ title: step.title, body: step.body, initialTagNames: [step.tag] });
      continue;
    }
    const notes = await db.getMobileNotes(true);
    const id = notes[step.index % notes.length]?.id;
    if (id === undefined) continue;
    if (step.op === "image") await db.storeMedia({ noteId: id, mimeType: "image/png", data: new Uint8Array(step.data).buffer });
    else if (step.op === "trash") await db.trashNote(id);
    else if (step.op === "archive") await db.toggleArchiveNote(id);
    else if (step.op === "pin") await db.togglePinNote(id);
    else await db.deleteNote(id);
  }
}

const edits = fc.array(edit, { minLength: 1, maxLength: 10 });

it("restores exactly what was backed up, and the automatic copy undoes the restore", async () => {
  // Each run continues from the library that the last one left behind.
  await fc.assert(fc.asyncProperty(edits, edits, async (first, second) => {
    await apply(first);
    const before = await contents();
    const archive = await service.createBackup();
    await apply(second);
    const changed = await contents();

    const { preRestoreBackupPath } = await service.restoreBackup({ archive });
    expect(await contents()).toEqual(before);
    test.sqlDb.run("INSERT INTO notes_fts(notes_fts, rank) VALUES ('integrity-check', 1)");

    await service.restoreBackup({ archive: await readFile(preRestoreBackupPath) });
    expect(await contents()).toEqual(changed);
  }), { numRuns: 5, endOnFailure: true });
}, 60_000);

it("refuses damaged archives and leaves the library untouched", async () => {
  await apply([
    { op: "create", title: "t", body: "b", tag: "home" },
    { op: "image", index: 0, data: new Uint8Array([1, 2, 3]) },
  ]);
  const archive = await service.createBackup();
  await apply([{ op: "delete", index: 0 }, { op: "create", title: "", body: "newer", tag: "work" }]);
  const before = await contents();
  const entries = [...readKeeperArchive(archive)].map(([path, data]) => ({ path, data }));

  const flipped = fc.record({ at: fc.nat(archive.length - 1), bit: fc.nat(7) }).map(({ at, bit }) => {
    const copy = Buffer.from(archive);
    copy.writeUInt8(copy.readUInt8(at) ^ (1 << bit), at);
    return copy;
  });
  const truncated = fc.nat(archive.length - 1).map(length => archive.subarray(0, length));
  const missing = fc.nat(entries.length - 1).map(gone => createKeeperArchive(entries.filter((_, i) => i !== gone)));
  const extra = fc.constantFrom("media/../../escape", "/etc/escape", "media/other.png")
    .map(path => ({ path, data: Buffer.from("x") }));
  const added = extra.map(entry => () => createKeeperArchive([...entries, entry]));

  await fc.assert(fc.asyncProperty(fc.oneof(truncated, missing, added), async (input) => {
    await expect((async () => {
      await service.restoreBackup({ archive: typeof input === "function" ? input() : input });
    })()).rejects.toThrow();
    expect(await contents()).toEqual(before);
  }), { numRuns: 25 });

  // Some bits, such as file times, carry nothing that a restore uses.
  await fc.assert(fc.asyncProperty(flipped, async (damaged) => {
    let read: Map<string, Buffer>;
    try { read = readKeeperArchive(damaged); } catch { return; }
    if (read.size === entries.length && entries.every(({ path, data }) => read.get(path)?.equals(data) === true)) return;
    await expect(service.restoreBackup({ archive: damaged })).rejects.toThrow();
    expect(await contents()).toEqual(before);
  }), { numRuns: 1000 });
}, 60_000);

it("removes the files that a failed restore had already added", async () => {
  await apply([
    { op: "create", title: "", body: "b", tag: "home" },
    { op: "image", index: 0, data: new Uint8Array([1]) },
  ]);
  const archive = await service.createBackup();
  await apply([{ op: "delete", index: 0 }]);
  const failing = createBackupService({
    dataDir: dirname(test.mediaDir), mediaDir: test.mediaDir,
    db: { ...(test.sqlDb as ServerSqliteAdapter), replaceDatabase: () => Promise.reject(new Error("busy")) },
  });
  await expect(failing.restoreBackup({ archive })).rejects.toThrow("busy");
  expect(await readdir(test.mediaDir)).toEqual([]);
});
