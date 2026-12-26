import { afterEach, describe, expect, it, vi } from "vitest";
import { createLinkMetadataQueue } from "../link-preview-queue.ts";
import type { KeeperDB } from "../../src/db/types.ts";
import { createKeeperDB } from "../../src/db/db-impl.ts";
import { createTestDb } from "../../src/db/__tests__/test-db.ts";
import { formatSqliteTimestamp } from "../../src/db/timestamps.ts";

describe("link metadata queue", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not schedule polling after being stopped during startup", async () => {
    vi.useFakeTimers();
    let resolveScan: ((count: number) => void) | undefined;
    const scan = new Promise<number>((resolve) => {
      resolveScan = resolve;
    });
    const db = {
      enqueueMissingLinkMetadataJobs: vi.fn(() => scan),
    } as unknown as KeeperDB;
    const queue = createLinkMetadataQueue({
      db,
      log: { warn: vi.fn() } as never,
      broadcast: vi.fn(),
    });

    const started = queue.start();
    queue.stop();
    if (resolveScan === undefined) throw new Error("Scan promise resolver was not initialized");
    resolveScan(0);
    await started;

    expect(vi.getTimerCount()).toBe(0);
  });

  it("logs a failure to queue instead of rejecting", async () => {
    vi.useFakeTimers();
    const warn = vi.fn();
    const full = () => Promise.reject(new Error("database or disk is full"));
    const db = { enqueueMissingLinkMetadataJobs: full, enqueueLinkMetadataJobsForUrls: full } as unknown as KeeperDB;
    const queue = createLinkMetadataQueue({ db, log: { warn } as never, broadcast: vi.fn() });
    await expect(queue.start()).resolves.toBeUndefined();
    await expect(queue.enqueueFromBody("https://a.example")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    queue.stop();
  });

  it("fetches in the background, keeps good previews through an outage and drops removed links", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const url = "http://93.184.216.34/page";
    let online = true;
    const fetchMock = vi.fn(() => online
      ? Promise.resolve(new Response('<meta property="og:image" content="/a.jpg">', { headers: { "content-type": "text/html" } }))
      : Promise.reject(new Error("offline")));
    vi.stubGlobal("fetch", fetchMock);
    let id = 0;
    const db = createKeeperDB({ db: createTestDb(), generateId: () => `note-${String(++id)}`, now: () => formatSqliteTimestamp() });
    const broadcast = vi.fn();
    const queue = createLinkMetadataQueue({ db, log: { warn: vi.fn() } as never, broadcast });
    const image = async () => (await db.getAllNotes())[0]?.link_metadata[0]?.image_url;
    const restart = async () => {
      queue.stop();
      await queue.start();
      await vi.advanceTimersByTimeAsync(5_000);
    };

    const note = await db.createNote({ body: url });
    await db.updateAppSettings({ linkPreviewFetchEnabled: false });
    await restart();
    expect(fetchMock).not.toHaveBeenCalled();
    await db.updateAppSettings({ linkPreviewFetchEnabled: true });
    await restart();
    expect(await image()).toBe("http://93.184.216.34/a.jpg");
    expect(broadcast).toHaveBeenCalledExactlyOnceWith("refresh");
    await restart();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    online = false;
    vi.setSystemTime(new Date("2026-01-09T00:00:00Z"));
    await restart();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await image()).toBe("http://93.184.216.34/a.jpg");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await db.updateNote({ id: note.id, body: "no link" });
    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    queue.stop();
  });

  it("rechecks a page without an image weekly, not on every start", async () => {
    let now = "2026-01-01 00:00:00";
    const db = createKeeperDB({ db: createTestDb(), generateId: () => "note", now: () => now });
    const url = "https://a.example/";
    await db.createNote({ body: url });
    await db.completeLinkMetadataJob({ url, status: "missing", image_url: null });
    expect(await db.enqueueMissingLinkMetadataJobs()).toBe(0);
    now = "2026-01-08 00:00:00";
    expect(await db.enqueueMissingLinkMetadataJobs()).toBe(1);
  });
});
