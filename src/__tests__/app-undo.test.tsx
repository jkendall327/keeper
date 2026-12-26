import { expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getNoteCardByText, getTestDB, renderApp } from './app-test-utils.tsx';

it('undoes archive and trash from the card and editor without rolling back edits', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  const note = await db.createNote({ body: 'Draft' });
  await renderApp();
  await user.click(await screen.findByText('Draft'));
  await user.type(screen.getByPlaceholderText('Note'), ' saved');
  const dialog = screen.getByRole('dialog', { name: 'Edit note' });
  await user.click(within(dialog).getByRole('button', { name: 'Archive note' }));
  await screen.findByText('Note archived');
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByText('Draft saved');
  await user.click(within(getNoteCardByText('Draft saved')).getByRole('button', { name: 'Delete note' }));
  await screen.findByText('Note moved to Trash');
  expect(await db.getNote(note.id)).toMatchObject({ trashed: true });
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('Draft saved')).toBeVisible();
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull(); });
});

it('undoes a mixed bulk archive in one request and leaves earlier archives alone', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  const old = await db.createNote({ body: 'Old', initialTagNames: ['work'] });
  await db.archiveNotes([old.id]);
  await db.createNote({ body: 'One', initialTagNames: ['work'] });
  await db.createNote({ body: 'Two', initialTagNames: ['work'] });
  const archive = vi.spyOn(db, 'archiveNotes');
  await renderApp('/tag/work');
  await screen.findByText('Old');
  screen.getByPlaceholderText('Take a note...').blur();
  await user.keyboard('{Control>}a{/Control}');
  await user.click(screen.getByTitle('Archive'));
  await screen.findByText('2 notes archived');
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => { expect(screen.queryByText('2 notes archived')).toBeNull(); });
  expect(archive).toHaveBeenCalledTimes(2);
  expect(await db.getArchivedNotes()).toMatchObject([{ id: old.id }]);
  expect(await db.getAllNotes()).toHaveLength(2);
});

it('supports keyboard bulk trash, restore and permanent deletion without a stale Undo', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  const one = await db.createNote({ body: 'First' });
  await db.createNote({ body: 'Second' });
  await renderApp();
  await screen.findByText('First');
  screen.getByPlaceholderText('Take a note...').blur();
  await user.keyboard('{Control>}a{/Control}');
  await user.keyboard('{Delete}');
  await screen.findByText('2 notes moved to Trash');
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByText('First');
  await user.click(within(getNoteCardByText('First')).getByRole('button', { name: 'Delete note' }));
  await screen.findByText('Note moved to Trash');
  await user.click(screen.getByText('Trash'));
  await user.click(await screen.findByRole('button', { name: 'Restore note' }));
  await screen.findByText('Note restored');
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByText('First');
  vi.stubGlobal('confirm', vi.fn(() => true));
  await user.click(screen.getByRole('button', { name: 'Delete note' }));
  await screen.findByText('Note permanently deleted');
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(await db.getNote(one.id)).toBeNull();
});

it('reports a failed undo and keeps the server state visible', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  await db.createNote({ body: 'Test' });
  await renderApp();
  await user.click(await screen.findByRole('button', { name: 'Delete note' }));
  vi.spyOn(db, 'restoreNote').mockRejectedValueOnce(new Error('Failed'));
  await user.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t undo');
  expect(screen.queryByText('Test')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('returns archived notes to In sight without extending their deadlines', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  await db.createNote({ body: 'Keep close', inSight: true });
  const [slot] = await db.getInSight();
  await renderApp();
  await screen.findByRole('button', { name: 'Remove from sight' });
  await user.click(screen.getByRole('button', { name: 'Archive note' }));
  await user.click(await screen.findByRole('button', { name: 'Undo' }));
  await screen.findByRole('button', { name: 'Remove from sight' });
  expect(await db.getInSight()).toMatchObject([{ id: slot?.id, expiresAt: slot?.expiresAt }]);
});

it('undoes deleting a tag, including its icon and its notes', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  await db.createNote({ body: 'Soup', initialTagNames: ['recipes'] });
  const [tag] = await db.getAllTags();
  await db.updateTagIcon(tag?.id ?? 0, 'home');
  await renderApp('/tag/recipes');
  await screen.findByText('Soup');
  await user.click(screen.getByRole('button', { name: 'Delete tag recipes' }));
  await screen.findByText('Tag “recipes” deleted');
  await waitFor(() => { expect(screen.queryByTestId('note-card-tag-recipes')).toBeNull(); });
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByTestId('note-card-tag-recipes')).toBeVisible();
  expect(await db.getAllTags()).toEqual([{ ...tag, icon: 'home' }]);
});
