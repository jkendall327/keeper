import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from './test-db.ts';
import { createKeeperDB } from '../db-impl.ts';
import { toNoteId, type KeeperDB } from '../types.ts';
import type { SqliteDb } from '../sqlite-db.ts';

describe('Note CRUD', () => {
  let api: KeeperDB;
  let db: SqliteDb;
  let idCounter: number;
  let timeCounter: number;

  beforeEach(() => {
    idCounter = 0;
    timeCounter = 0;
    db = createTestDb();
    api = createKeeperDB({
      db,
      generateId: () => `test-id-${String(++idCounter)}`,
      now: () => `2025-01-15 12:00:${String(timeCounter++).padStart(2, '0')}`,
    });
  });

  it('preserves concurrent partial updates to different fields', async () => {
    const note = await api.createNote({ title: 'Original', body: 'Original body' });
    await Promise.all([
      api.updateNote({ id: note.id, title: 'New title' }),
      api.updateNote({ id: note.id, body: 'https://example.com' }),
    ]);
    expect(await api.getNote(note.id)).toMatchObject({
      title: 'New title', body: 'https://example.com', has_links: true,
    });
  });

  it.each(['togglePinNote', 'toggleArchiveNote'] as const)('applies both concurrent %s calls', async (method) => {
    const note = await api.createNote({ body: 'Note' });
    await Promise.all([api[method](note.id), api[method](note.id)]);
    expect(await api.getNote(note.id)).toMatchObject({ pinned: false, archived: false });
  });

  it('refuses to change a note that no longer exists', async () => {
    const gone = toNoteId('gone');
    expect(await api.getNote(gone)).toBeNull();
    for (const change of [
      () => api.updateNote({ id: gone, body: 'x' }),
      () => api.togglePinNote(gone),
      () => api.toggleArchiveNote(gone),
      () => api.addTag(gone, 'x'),
      () => api.removeTag(gone, 'x'),
    ]) await expect(change()).rejects.toThrow('Note not found: gone');
    expect(await api.getAllTags()).toEqual([]);
  });

  it('skips missing notes in a selection and accepts an empty one', async () => {
    const keep = await api.createNote({ body: 'keep', initialTagNames: ['a'] });
    const chosen = await api.createNote({ body: 'chosen' });
    const gone = toNoteId('gone');
    for (const ids of [[], [gone]]) {
      expect(await api.archiveNotes(ids)).toEqual([]);
      await api.trashNotes(ids);
      await api.restoreNotes(ids);
      await api.removeTagFromNotes(ids, 'a');
      await api.deleteNotes(ids);
    }
    await api.addTagToNotes([], 'unused');
    expect((await api.getAllTags()).map(tag => tag.name)).toEqual(['a']);
    await api.deleteNotes([gone, chosen.id]);
    expect(await api.getAllNotes()).toEqual([keep]);
  });

  describe('createNote', () => {
    it('creates a note and returns it with correct fields', async () => {
      const note = await api.createNote({ title: 'Test', body: 'Content' });
      expect(note).toMatchObject({
        id: 'test-id-1',
        title: 'Test',
        body: 'Content',
        has_links: false,
        created_at: '2025-01-15 12:00:00',
        updated_at: '2025-01-15 12:00:00',
        tags: [],
      });
    });

    it('creates a note with initial tags atomically in one call', async () => {
      const note = await api.createNote({
        body: 'tagged at creation',
        initialTagNames: ['work', ' work ', '', 'later', 'work'],
      });

      expect(note.tags.map((tag) => tag.name)).toEqual(['work', 'later']);
      await expect(api.getAllTags()).resolves.toMatchObject([
        { name: 'later' },
        { name: 'work' },
      ]);
    });
  });

  describe('getNote', () => {
    it('rejects malformed SQLite boolean values in note rows', async () => {
      const created = await api.createNote({ body: 'test' });
      db.run('UPDATE notes SET has_links = 2 WHERE id = ?', [created.id]);

      await expect(Promise.resolve().then(() => api.getNote(created.id))).rejects.toThrow(
        'Expected has_links to be a SQLite boolean',
      );
    });
  });

  describe('getAllNotes', () => {
    it('orders millisecond timestamps alongside legacy second-precision timestamps', async () => {
      const timestamps = [
        '2025-01-15 12:00:00',
        '2025-01-15 12:00:00.125',
        '2025-01-15 12:00:00.875',
      ];
      const apiWithMixedPrecision = createKeeperDB({
        db: createTestDb(),
        generateId: () => `mixed-id-${String(++idCounter)}`,
        now: () => timestamps.shift() ?? '2025-01-15 12:00:01.000',
      });
      const legacy = await apiWithMixedPrecision.createNote({ body: 'legacy' });
      const early = await apiWithMixedPrecision.createNote({ body: 'early' });
      const late = await apiWithMixedPrecision.createNote({ body: 'late' });

      const notes = await apiWithMixedPrecision.getAllNotes();
      expect(notes.map((note) => note.id)).toEqual([late.id, early.id, legacy.id]);
    });
  });

  describe('updateNote', () => {
    it('updates updated_at timestamp', async () => {
      const note = await api.createNote({ body: 'test' });
      expect(note.updated_at).toBe('2025-01-15 12:00:00');

      const updated = await api.updateNote({ id: note.id, body: 'updated' });
      expect(updated.updated_at).toBe('2025-01-15 12:00:01');
    });
  });
});
