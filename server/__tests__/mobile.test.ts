import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMobileServer, registerMobileRoutes } from "../mobile.ts";
import { createTestApp, multipartBody, type TestApp } from "./test-app.ts";
import { toNoteId } from "../../src/db/types.ts";

const key = "fixture-android-test-key";
const peer = { "x-forwarded-for": "100.64.0.5" };
const headers = { ...peer, authorization: "Bearer " + key };
const url = "/api/mobile/notes";
const id = toNoteId(crypto.randomUUID());
const saved = vi.fn();
let dir: string;
let test: TestApp;
let app: Awaited<ReturnType<typeof createMobileServer>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mobile-"));
  await writeFile(join(dir, "key"), key);
  await writeFile(join(dir, "apk"), "installer");
  test = await createTestApp();
  app = await createMobileServer(join(dir, "key"), join(dir, "apk"), [peer["x-forwarded-for"]]);
  saved.mockClear();
  registerMobileRoutes(app, test.db, test.media, saved);
});

afterEach(async () => {
  await app.close();
  await test.app.close();
  await test.cleanup?.();
  await rm(dir, { recursive: true });
});

it("limits the installer to allowed devices and requires pairing for all data", async () => {
  expect((await app.inject({ url: "/keeper.apk" })).statusCode).toBe(403);
  expect((await app.inject({ url: "/keeper.apk", headers: peer })).body).toBe("installer");
  expect((await app.inject({ url, headers: peer })).statusCode).toBe(401);
  expect((await app.inject({ url, headers: { ...headers, "x-forwarded-for": "100.64.0.6" } })).statusCode).toBe(403);
  expect((await app.inject({ url: "/api/notes", headers })).statusCode).toBe(404);
  expect((await app.inject({ url: "/api/backups", headers })).statusCode).toBe(404);
});

it("only advertises published updates to paired devices and picks up releases without restarting", async () => {
  const path = "/api/mobile/update";
  expect((await app.inject({ url: path, headers: peer })).statusCode).toBe(401);
  expect((await app.inject({ url: path, headers: { authorization: headers.authorization } })).statusCode).toBe(403);
  expect((await app.inject({ url: path, headers })).statusCode).toBe(204);
  for (const versionCode of [7, 8]) {
    const release = { versionCode, versionName: "test", sha256: "a".repeat(64), bytes: 100 };
    await writeFile(join(dir, "apk.json"), JSON.stringify(release));
    const result = await app.inject({ url: path, headers });
    expect(result.json()).toEqual(release);
    expect(result.headers["cache-control"]).toContain("no-store");
  }
});

it("acknowledges a retried capture once and cannot resurrect it after deletion", async () => {
  const put = (body: string) => app.inject({ method: "PUT", url: url + "/" + id, headers,
    payload: { body, pinned: true, todo: true } });
  expect((await put("milk")).json()).toEqual({ id });
  expect((await put("milk")).statusCode).toBe(200);
  expect((await put("bread")).statusCode).toBe(409);
  const initial = await app.inject({ url, headers });
  expect(initial.json()).toMatchObject({ version: 1, notes: [{ id, body: "milk", pinned: true, tags: ["TODO"] }] });
  const conditional = { ...headers, "if-none-match": String(initial.headers.etag) };
  expect((await app.inject({ url, headers: conditional })).statusCode).toBe(304);
  await test.db.deleteNote(id);
  expect((await put("milk")).statusCode).toBe(200);
  expect((await app.inject({ url, headers: conditional })).json()).toEqual({ version: 1, notes: [] });
  expect(saved).toHaveBeenCalledTimes(1);
});

it("commits the attachment once, including when a response was lost", async () => {
  const put = (content: string) => {
    const { body, contentType } = multipartBody({ note: JSON.stringify({ body: "" }) },
      { field: "image", filename: "a.png", contentType: "image/png", content });
    return app.inject({ method: "PUT", url: url + "/" + id, headers: { ...headers, "content-type": contentType }, payload: body });
  };
  expect((await put("image")).statusCode).toBe(200);
  expect((await put("image")).statusCode).toBe(200);
  expect((await put("changed")).statusCode).toBe(409);
  const media = await test.db.getMediaForNote(id);
  expect(media).toHaveLength(1);
  expect((await app.inject({ url: "/api/mobile/media/" + String(media[0]?.id), headers })).body).toBe("image");
  expect(saved).toHaveBeenCalledTimes(1);
});

it("merges independent fields, rejects competing edits and makes replay harmless", async () => {
  const note = await test.db.createNote({ title: "At home", body: "tea", initialTagNames: ["food"] });
  const base = (await test.db.getMobileNotes())[0];
  if (base === undefined) throw new Error("Missing fixture");
  const edit = (next: typeof base, op = crypto.randomUUID()) => app.inject({
    method: "PUT", url: "/api/mobile/edits/" + op, headers, payload: { base, next },
  });
  await test.db.updateNote({ id: note.id, title: "Shopping", revision: note.revision });
  await test.db.addTag(note.id, "house");
  const op = crypto.randomUUID();
  const next = { ...base, body: "coffee", pinned: true, tags: ["TODO"] };
  expect((await edit(next, op)).statusCode).toBe(200);
  expect((await edit({ ...base, body: "juice" })).statusCode).toBe(409);
  expect((await edit({ ...base, trashed: true })).statusCode).toBe(409);
  const stale = await test.app.inject({ method: "PUT", url: "/api/notes/" + note.id,
    payload: { revision: note.revision, body: "cookies" } });
  expect(stale.statusCode).toBe(409);
  expect(stale.json()).toMatchObject({ current: { body: "coffee", revision: 3 } });
  await test.db.updateNote({ id: note.id, body: "bread", revision: 3 });
  expect((await edit(next, op)).statusCode).toBe(200);
  expect((await edit({ ...next, body: "new" }, op)).statusCode).toBe(409);
  const rows = await test.db.getMobileNotes();
  expect(rows).toMatchObject([{ title: "Shopping", body: "bread", pinned: true, revision: 4 }]);
  expect(rows[0]?.tags.sort()).toEqual(["TODO", "house"]);
  expect(saved).toHaveBeenCalledTimes(1);
});

it("keeps trash out of old clients and allows restore without resurrecting deleted notes", async () => {
  const note = await test.db.createNote({ body: "save me" });
  await test.db.trashNote(note.id);
  expect((await app.inject({ url, headers })).json()).toMatchObject({ notes: [] });
  expect((await app.inject({ url: url + "?version=2", headers })).json()).toMatchObject({
    version: 2, notes: [{ id: note.id, trashed: true }],
  });
  const base = (await test.db.getMobileNotes(true))[0];
  const restore = () => app.inject({ method: "PUT", url: "/api/mobile/edits/" + crypto.randomUUID(),
    headers, payload: { base, next: { ...base, trashed: false } } });
  expect((await restore()).statusCode).toBe(200);
  await test.db.deleteNote(note.id);
  expect((await restore()).statusCode).toBe(409);
});

it("refreshes mobile tag icons even when the notes are unchanged", async () => {
  await test.db.createNote({ body: "tea", initialTagNames: ["food"] });
  const request = { url: url + "?version=2", headers };
  const before = await app.inject(request);
  const tag = (await test.db.getAllTags()).find(item => item.name === "food");
  if (tag === undefined) throw new Error("Missing tag");
  await test.db.updateTagIcon(tag.id, "restaurant");
  const after = await app.inject({ ...request, headers: { ...headers, "if-none-match": String(before.headers.etag) } });
  expect(after.json()).toMatchObject({ tags: ["food"], tagIcons: { food: "restaurant" } });
});
