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
