import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useBulkNoteActions } from '../hooks/useBulkNoteActions.ts';
import { createKeeperDB } from '../db/db-impl.ts';
import { createTestDb } from '../db/__tests__/test-db.ts';

it('counts distinct case-sensitive tags independently across selected notes', async () => {
  let id = 0;
  const db = createKeeperDB({ db: createTestDb(), generateId: () => String(++id), now: () => '2026-01-01 00:00:00' });
  const first = await db.createNote({ body: 'First', initialTagNames: ['work', 'Work'] });
  const second = await db.createNote({ body: 'Second', initialTagNames: ['work'] });
  const { result } = renderHook(() => useBulkNoteActions({
    archiveNotes: vi.fn(), runCleanup: vi.fn(), cleaningUp: false,
    cleanupArchiveTaggedEnabled: false, cleanupAutoTagRulesEnabled: false,
    deleteNotes: vi.fn(), displayedNotes: [first, second], isTrashView: false,
    restoreNotes: vi.fn(), trashNotes: vi.fn(),
  }));
  act(() => { result.current.handleSelectAll(); });
  expect(result.current.bulkAppliedTags.map((tag) => tag.name)).toEqual(['work']);
  expect(result.current.bulkIndeterminateTags.map((tag) => tag.name)).toEqual(['Work']);
});
