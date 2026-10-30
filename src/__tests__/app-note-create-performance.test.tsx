import { describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getTestDB, renderApp } from './app-test-utils.tsx';

const markdownTracker = vi.hoisted(() => ({ renderCount: 0 }));

vi.mock('../components/MarkdownPreview.tsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/MarkdownPreview.tsx')>();
  return {
    MarkdownPreview: (props: React.ComponentProps<typeof actual.MarkdownPreview>) => {
      markdownTracker.renderCount += 1;
      return <actual.MarkdownPreview {...props} />;
    },
  };
});

async function measureQuickAdd(existingNoteCount: number) {
  const db = getTestDB();
  await db.togglePinNote((await db.createNote({ body: 'Pinned note' })).id);
  for (let i = 0; i < existingNoteCount; i++) await db.createNote({ body: `Existing note ${String(i)}` });
  const list = vi.spyOn(db, 'getAllNotes');
  const user = userEvent.setup();
  await renderApp();
  await screen.findByText(`Existing note ${String(existingNoteCount - 1)}`);
  const initialRenders = markdownTracker.renderCount;
  const initialListCalls = list.mock.calls.length;

  await user.type(screen.getByPlaceholderText('Take a note...'), `Added after ${String(existingNoteCount)}{Enter}`);
  await screen.findByText(`Added after ${String(existingNoteCount)}`);

  const cards = Array.from(document.querySelectorAll('[data-note-id]'), (card) => card.textContent);
  return {
    cardRenders: markdownTracker.renderCount - initialRenders,
    inboxFetches: list.mock.calls.length - initialListCalls,
    // The new note belongs after pinned notes and before older notes.
    newNoteIndex: cards.findIndex((text) => text.includes(`Added after ${String(existingNoteCount)}`)),
    pinnedNoteIndex: cards.findIndex((text) => text.includes('Pinned note')),
  };
}

describe('adding a note', () => {
  it.each([10, 20, 40])('renders only the new card with %i existing notes', async (existingNoteCount) => {
    const result = await measureQuickAdd(existingNoteCount);

    expect(result.inboxFetches).toBe(0);
    expect(result.cardRenders).toBe(1);
    expect(result.pinnedNoteIndex).toBe(0);
    expect(result.newNoteIndex).toBe(1);
  });
});

describe('opening a large inbox', () => {
  async function measureInboxAt(noteCount: number) {
    const db = getTestDB();
    const existing = (await db.getAllNotes()).length;
    for (let i = existing; i < noteCount; i++) await db.createNote({ body: `Stored note ${String(i)}` });
    cleanup();
    const initialRenders = markdownTracker.renderCount;
    await renderApp();
    await screen.findByText(`Stored note ${String(noteCount - 1)}`);
    return {
      cardRenders: markdownTracker.renderCount - initialRenders,
      mountedCards: document.querySelectorAll('[data-note-id]').length,
    };
  }

  it('renders the same number of cards for 100, 200 and 400 notes', async () => {
    const small = await measureInboxAt(100);
    const medium = await measureInboxAt(200);
    const large = await measureInboxAt(400);

    expect(small.mountedCards).toBeLessThan(30);
    expect(medium).toEqual(small);
    expect(large).toEqual(small);
  });
});
