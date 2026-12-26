import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from './test-db.ts';
import { createKeeperDB } from '../db-impl.ts';
import { toNoteId, type KeeperDB } from '../types.ts';

// model.test.ts covers what each operation does to every note and view.
describe('Tags', () => {
  let api: KeeperDB;
  let idCounter: number;

  beforeEach(() => {
    idCounter = 0;
    api = createKeeperDB({
      db: createTestDb(),
      generateId: () => `test-id-${String(++idCounter)}`,
      now: () => '2025-01-15 12:00:00',
    });
  });

  it.each([false, true])('keeps autotag rules following a renamed tag (merge: %s)', async (merge) => {
    const note = await api.createNote({ body: 'https://example.com' });
    await api.addTag(note.id, 'old');
    if (merge) await api.addTag(note.id, 'new');
    await api.createAutoTagRule({ pattern: 'example', tagNames: ['old'] });
    await api.createAutoTagRule({ pattern: 'example', tagNames: ['old', 'new'] });

    await api.renameTag('old', 'new');

    const rules = await api.getAutoTagRules();
    expect(rules.map((rule) => rule.tagNames)).toEqual([['new'], ['new']]);
    await api.removeTag(note.id, 'new');
    await api.runAutoTagRules();
    expect((await api.getNote(note.id))?.tags.map((tag) => tag.name)).toEqual(['new']);
    expect((await api.getAllTags()).map((tag) => tag.name)).toEqual(['new']);
  });

  it('rolls back the whole batch, including a new label, on failure', async () => {
    const note = await api.createNote({ body: 'Valid note' });
    expect(() => api.addTagToNotes([note.id, toNoteId('missing')], 'rollback')).toThrow();
    expect((await api.getNote(note.id))?.tags).toEqual([]);
    expect(await api.getAllTags()).toEqual([]);
  });

  it('runs the same few statements however many notes are selected', async () => {
    for (const size of [8, 16, 32]) {
      const sql = createTestDb();
      let statements = 0;
      let transactions = 0;
      let insideTransaction = false;
      const counted = {
        ...sql,
        run: (...args: Parameters<typeof sql.run>) => {
          statements++;
          expect(insideTransaction).toBe(true);
          sql.run(...args);
        },
        query: (...args: Parameters<typeof sql.query>) => { statements++; return sql.query(...args); },
        transaction: <T,>(fn: () => T): T => {
          transactions++;
          return sql.transaction(() => {
            insideTransaction = true;
            try { return fn(); } finally { insideTransaction = false; }
          });
        },
      };
      let nextId = 0;
      const deps = { db: sql, generateId: () => String(++nextId), now: () => '2025-01-15 12:00:00' };
      const seed = createKeeperDB(deps);
      const ids = [];
      for (let i = 0; i < size; i++) ids.push((await seed.createNote({ body: 'Batch note' })).id);
      // Instrument only the real label method, after migrations and setup.
      const { createKeeperDBContext } = await import('../impl/context.ts');
      const { createTagMethods } = await import('../impl/tags.ts');
      const methods = createTagMethods(createKeeperDBContext({ ...deps, db: counted }));
      await methods.addTagToNotes(ids, 'batch');
      expect(transactions).toBe(1);
      expect(statements).toBe(3);
      expect((await seed.getAllNotes()).every((note) => note.tags.length === 1)).toBe(true);
      sql.close?.();
    }
  });
});
