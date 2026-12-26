import { expect, it } from 'vitest';
import { createTestDb } from './test-db.ts';
import { createKeeperDB } from '../db-impl.ts';

// Storing and deleting files is covered with real ones in server/__tests__.
it('lists only a note\'s own attachments, oldest first', async () => {
  const db = createTestDb();
  let id = 0;
  const api = createKeeperDB({ db, generateId: () => `note-${String(++id)}`, now: () => '2025-01-15 12:00:00' });
  const note = await api.createNote({ body: 'one' });
  const other = await api.createNote({ body: 'two' });
  const add = (mediaId: string, noteId: string, time: string) => {
    db.run('INSERT INTO media (id, note_id, mime_type, filename, created_at) VALUES (?, ?, ?, ?, ?)',
      [mediaId, noteId, 'image/png', `${mediaId}.png`, `2025-01-15 12:0${time}:00`]);
  };
  add('late', note.id, '2');
  add('early', note.id, '1');
  add('elsewhere', other.id, '0');
  const media = await api.getMediaForNote(note.id);
  expect(media.map(item => item.id)).toEqual(['early', 'late']);
  expect(media[0]).toEqual({
    id: 'early', note_id: note.id, mime_type: 'image/png', filename: 'early.png', created_at: '2025-01-15 12:01:00',
  });
  expect(await api.getMediaForNote(other.id)).toHaveLength(1);
});
