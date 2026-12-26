import { expect, it } from "vitest";
import * as fc from "fast-check";
import type { MobileState } from "../../src/db/types.ts";
import { registerMobileRoutes } from "../mobile.ts";
import { createTestApp } from "./test-app.ts";
import Fastify from "fastify";

// A phone edits its last snapshot while offline, the desktop changes the same note,
// and any response may be lost so that the phone sends the edit again.

const change = fc.record({
  title: fc.constantFrom("a", "b", "c"),
  body: fc.constantFrom("one", "two", "three"),
  tags: fc.uniqueArray(fc.constantFrom("TODO", "home", "work")).map(tags => tags.sort()),
  pinned: fc.boolean(),
  archived: fc.boolean(),
  trashed: fc.boolean(),
}, { requiredKeys: [] });
type Change = Partial<Omit<MobileState, "id" | "revision">>;

const step = fc.oneof(
  fc.record({ kind: fc.constant("sync" as const) }),
  fc.record({ kind: fc.constant("desktop" as const), change }),
  fc.record({ kind: fc.constant("phone" as const), change, sends: fc.integer({ min: 1, max: 3 }) }),
  fc.record({ kind: fc.constant("replay" as const), index: fc.nat(10) }),
  fc.record({ kind: fc.constant("reuse" as const), index: fc.nat(10), change }),
);

it("merges phone and desktop edits field by field, whatever is lost or repeated", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 25, size: "max" }), async steps => {
    const test = await createTestApp();
    const mobile = Fastify();
    const { db } = test;
    const saved: string[] = [];
    registerMobileRoutes(mobile, db, test.media, body => saved.push(body));
    const read = async (): Promise<MobileState> => {
      const note = (await mobile.inject("/api/mobile/notes?version=2")).json<{ notes: MobileState[] }>().notes[0];
      if (note === undefined) throw new Error("Missing note");
      const { id, revision, title, body, pinned, archived, trashed } = note;
      return { id, revision, title, body, tags: note.tags.sort(), pinned, archived, trashed };
    };
    const send = (operation: string, payload: object) =>
      mobile.inject({ method: "PUT", url: "/api/mobile/edits/" + operation, payload });
    try {
      const { id } = await db.createNote({ title: "a", body: "one" });
      let base = await read();
      const accepted: { operation: string; payload: { base: MobileState; next: MobileState } }[] = [];
      for (const action of steps) {
        const before = await read();
        const inbox = await db.getNote(id);
        switch (action.kind) {
          case "sync":
            base = before;
            break;
          case "desktop": {
            const { title, body, tags, pinned, archived, trashed }: Change = action.change;
            if (title !== undefined || body !== undefined) {
              await db.updateNote({ id, ...(title === undefined ? {} : { title }), ...(body === undefined ? {} : { body }) });
            }
            for (const tag of ["TODO", "home", "work"]) {
              if (tags !== undefined) await (tags.includes(tag) ? db.addTag(id, tag) : db.removeTag(id, tag));
            }
            if (pinned !== undefined && pinned !== before.pinned) await db.togglePinNote(id);
            if (archived !== undefined && archived !== before.archived) await db.toggleArchiveNote(id);
            if (trashed !== undefined) await (trashed ? db.trashNote(id) : db.restoreNote(id));
            break;
          }
          case "phone": {
            const next: MobileState = { ...base, ...action.change };
            const operation = crypto.randomUUID();
            const savedBefore = saved.length;
            const statuses = [];
            for (let i = 0; i < action.sends; i++) statuses.push((await send(operation, { base, next })).statusCode);
            const after = await read();

            const competing = (["title", "body"] as const).some(key =>
              base[key] !== next[key] && before[key] !== base[key] && before[key] !== next[key]);
            const trashChanged = base.trashed !== next.trashed;
            const conflict = before.trashed !== base.trashed || competing ||
              (trashChanged && (before.title !== base.title || before.body !== base.body));
            expect(new Set(statuses)).toEqual(new Set([conflict ? 409 : 200]));
            if (conflict) {
              expect(after).toEqual(before);
              expect(saved).toHaveLength(savedBefore);
              break;
            }
            expect(saved).toHaveLength(savedBefore + 1);
            accepted.push({ operation, payload: { base, next } });
            const pick = <K extends keyof MobileState>(key: K) => base[key] === next[key] ? before[key] : next[key];
            expect(after).toEqual({
              id, revision: after.revision,
              title: pick("title"), body: pick("body"), pinned: pick("pinned"), archived: pick("archived"), trashed: next.trashed,
              tags: [...new Set([...before.tags.filter(tag => !base.tags.includes(tag) || next.tags.includes(tag)),
                ...next.tags.filter(tag => !base.tags.includes(tag))])].sort(),
            });
            // Changes to the text and to the trash each bump the revision once.
            expect(after.revision - before.revision).toBe(
              Number(after.title !== before.title || after.body !== before.body) + Number(after.trashed !== before.trashed));
            // The phone labels this control "Complete TODO" when the note is a TODO.
            const now = await db.getNote(id);
            const completes = !base.archived && next.archived && after.tags.includes("TODO");
            const reopens = !after.archived || !after.tags.includes("TODO");
            expect(now?.todoCompleted).toBe(completes || (!reopens && inbox?.todoCompleted === true && before.tags.includes("TODO")));
            break;
          }
          case "replay":
          case "reuse": {
            const previous = accepted[action.index % accepted.length];
            if (previous === undefined) break;
            const { operation, payload } = previous;
            const next = action.kind === "reuse" ? { ...payload.next, ...action.change } : payload.next;
            const same = JSON.stringify(next) === JSON.stringify(payload.next);
            expect((await send(operation, { ...payload, next })).statusCode).toBe(same ? 200 : 409);
            expect(await read()).toEqual(before);
          }
        }
      }
    } finally {
      await mobile.close();
      await test.app.close();
      await test.cleanup?.();
    }
  }), { numRuns: 60 });
}, 60_000);

it("completing a TODO on the phone silences its reminder and leaves the desktop's open list", async () => {
  const test = await createTestApp();
  const mobile = Fastify();
  registerMobileRoutes(mobile, test.db, test.media, () => undefined);
  try {
    const { db } = test;
    const note = await db.createNote({ body: "bins", initialTagNames: ["TODO"] });
    await db.setReminder({ noteId: note.id, dueAtUtcMs: 1_000, scheduledTimeZone: "UTC", scheduledLocal: "1970-01-01T00:00" });
    const put = async (archived: boolean) => {
      const base = (await db.getMobileNotes())[0];
      expect((await mobile.inject({ method: "PUT", url: "/api/mobile/edits/" + crypto.randomUUID(),
        payload: { base, next: { ...base, archived } } })).statusCode).toBe(200);
    };
    await put(true);
    expect(await db.getOpenTodos()).toEqual([]);
    expect(await db.surfaceDueReminders(2_000)).toBe(0);
    await put(false);
    expect((await db.getOpenTodos()).map(item => item.id)).toEqual([note.id]);
    expect(await db.surfaceDueReminders(2_000)).toBe(1);
  } finally {
    await mobile.close();
    await test.app.close();
    await test.cleanup?.();
  }
});
