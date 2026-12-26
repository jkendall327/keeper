import { expect, it } from 'vitest';
import { createKeeperDB } from '../db-impl.ts';
import { createTestDb } from './test-db.ts';
import type { NoteId } from '../types.ts';

function setup() {
  const db = createTestDb();
  let id = 0;
  let seconds = 10;
  return { db, api: createKeeperDB({ db, generateId: () => `note-${String(++id)}`, now: () => `2025-01-15 12:00:${String(seconds++)}` }) };
}

it('selects every note in a library larger than the SQLite variable limit', async () => {
  const { db, api } = setup();
  const size = 33_000;
  db.run(`INSERT INTO notes (id, title, body, created_at, updated_at)
    SELECT 'n' || value, '', 'x', '2025-01-15 12:00:00', '2025-01-15 12:00:00'
    FROM (WITH RECURSIVE c(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM c WHERE value < ?) SELECT value FROM c)`, [size]);
  const ids = Array.from({ length: size }, (_, i) => `n${String(i + 1)}` as NoteId);
  await api.addTagToNotes(ids, 'all');
  expect((await api.archiveNotes(ids)).length).toBe(size);
  await api.trashNotes(ids);
  expect(await api.getTrashedNotes()).toHaveLength(size);
  await api.restoreNotes(ids);
  await api.removeTagFromNotes(ids, 'all');
  expect(await api.getArchivedNotes()).toHaveLength(size);
  expect(await api.getUntaggedNotes()).toHaveLength(size);
  await api.deleteNotes(ids);
  expect(db.query('SELECT COUNT(*) AS n FROM notes')).toEqual([{ n: 0 }]);
});

it('ignores spaces around a tag name and refuses a blank one', async () => {
  const { api } = setup();
  const note = await api.createNote({ body: 'x', initialTagNames: ['home'] });
  expect((await api.addTag(note.id, ' home ')).tags).toHaveLength(1);
  await api.renameTag('home', ' house ');
  expect((await api.getAllTags()).map(tag => tag.name)).toEqual(['house']);
  await expect(api.addTag(note.id, '  ')).rejects.toThrow('Tag name is required');
  await expect(async () => { await api.renameTag('house', ' '); }).rejects.toThrow('Tag name is required');
  expect((await api.getAllTags()).map(tag => tag.name)).toEqual(['house']);
});

it('carries a reminder over from a duplicate that cleanup removes', async () => {
  const { api } = setup();
  await api.createNote({ body: 'bins' });
  const duplicate = await api.createNote({ body: 'bins' });
  await api.setReminder({ noteId: duplicate.id, dueAtUtcMs: 1000, scheduledTimeZone: 'UTC', scheduledLocal: '1970-01-01T00:00' });
  await api.deduplicateNotes();
  expect(await api.surfaceDueReminders(2000)).toBe(1);
});
