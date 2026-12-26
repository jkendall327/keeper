import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from './test-db.ts';
import { createKeeperDB } from '../db-impl.ts';
import type { KeeperDB } from '../types.ts';

describe('FTS5 Search', () => {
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

  it('partial word matching works with explicit wildcard', async () => {
    await api.createNote({ title: 'Development', body: 'Software development notes' });

    const results = await api.search('develop*');
    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe('Development');
  });

  it('escapes special characters safely', async () => {
    await api.createNote({ title: 'C++ Programming', body: 'Learn C++' });

    // Should not throw, should find the note
    const results = await api.search('C++');
    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe('C++ Programming');
  });

  it('handles queries with quotes', async () => {
    await api.createNote({ title: 'The "Best" Tutorial', body: 'Top rated' });

    // Quotes should be escaped and not cause syntax errors
    const results = await api.search('"best"');
    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe('The "Best" Tutorial');
  });
});
