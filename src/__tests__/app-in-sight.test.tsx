import { expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { SIGHT_DURATION_MS } from '../db/types.ts';
import { getNoteCardByText, getTestApiFetch, getTestDB, renderApp } from './app-test-utils.tsx';

it('keeps an inbox note in sight and dismisses it without changing pin state', async () => {
  const db = getTestDB();
  const note = await db.createNote({ body: 'Pick up the frame', pinned: true });
  const user = userEvent.setup();
  await renderApp();
  const card = within(getNoteCardByText(note.body));
  const keep = await card.findByRole('button', { name: 'Keep in sight for 3 days' });
  await waitFor(() => expect(keep).toBeEnabled());
  await user.click(keep);
  const remove = await card.findByRole('button', { name: 'Remove from sight' });
  expect(await db.getInSight()).toMatchObject([{ id: note.id, pinned: true }]);
  await user.click(remove);
  await waitFor(async () => { expect(await db.getInSight()).toEqual([]); });
  expect(await db.getNote(note.id)).toEqual(note);
});

it('enforces capacity atomically, renews at capacity, expires and frees slots without touching notes', async () => {
  const db = getTestDB();
  const time = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(time);
  const kept = await db.createNote({ body: 'Keep', pinned: true, inSight: true });
  for (let i = 0; i < 4; i++) await db.createNote({ body: String(i), inSight: true });
  const capture = () => getTestApiFetch()('/api/notes', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Keeper-Source': 'extension' },
    body: JSON.stringify({ body: 'Sixth', inSight: true, pinned: true }),
  });
  expect((await capture()).status).toBe(409);
  expect(await db.getAllNotes()).toHaveLength(5);
  clock.mockReturnValue(time + 1000);
  await db.keepInSight(kept.id);
  clock.mockReturnValue(time + SIGHT_DURATION_MS);
  expect(await db.getInSight()).toMatchObject([{ id: kept.id }]);
  expect((await capture()).status).toBe(200);
  clock.mockReturnValue(time + SIGHT_DURATION_MS + 1000);
  expect(await db.getInSight()).toMatchObject([{ body: 'Sixth', pinned: true }]);
  expect(await db.getNote(kept.id)).toEqual(kept);
  expect(await db.getAllNotes()).toHaveLength(6);
});

it('drops archived, trashed and deleted notes permanently from sight', async () => {
  const db = getTestDB();
  const a = await db.createNote({ body: 'a', inSight: true });
  const b = await db.createNote({ body: 'b', inSight: true });
  const c = await db.createNote({ body: 'c', inSight: true });
  await db.archiveNotes([a.id]);
  await db.trashNote(b.id);
  await db.deleteNote(c.id);
  expect(await db.getInSight()).toEqual([]);
  await db.toggleArchiveNote(a.id);
  await db.restoreNote(b.id);
  expect(await db.getInSight()).toEqual([]);
});

it('accepts a pinned address bar capture with special characters and clears the URL', async () => {
  await renderApp('/share#pin=1&text=Tea+%26+coffee%3F');
  await waitFor(() => { expect(window.location.pathname).toBe('/inbox'); });
  expect(window.location.hash).toBe('');
  expect(await getTestDB().getAllNotes()).toMatchObject([{ body: 'Tea & coffee?', pinned: true }]);
});

it('groups the inbox below pins and browses that order with no duplicate cards', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  const old = await db.createNote({ body: 'Older' });
  await db.createNote({ body: 'Recent', inSight: true });
  await db.createNote({ body: 'Both', inSight: true, pinned: true });
  await db.createNote({ body: 'Ordinary' });
  await db.keepInSight(old.id);
  await renderApp();
  const row = await screen.findByRole('region', { name: 'In sight' });
  expect(within(row).getByText('Older')).toBeVisible();
  expect(within(row).queryByText('Both')).toBeNull();
  const cardTexts = () => Array.from(document.querySelectorAll('[data-note-id] p'), p => p.textContent);
  expect(cardTexts()).toEqual(['Both', 'Older', 'Recent', 'Ordinary']);
  await user.click(screen.getByText('Both'));
  await user.click(await screen.findByRole('button', { name: 'Next note' }));
  await waitFor(() => { expect(screen.getByPlaceholderText('Note')).toHaveValue('Older'); });
  await user.keyboard('{Escape}');
  await user.click(within(getNoteCardByText('Older')).getByRole('button', { name: 'Remove from sight' }));
  await waitFor(() => { expect(cardTexts()).toEqual(['Both', 'Recent', 'Ordinary', 'Older']); });
});
