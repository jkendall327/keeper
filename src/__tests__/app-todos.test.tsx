import { expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getSidebar, getTestApiFetch, getTestDB, renderApp } from './app-test-utils.tsx';

it('captures TODOs separately from all five occupied slots without fetching the inbox', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  for (let i = 0; i < 5; i++) await db.createNote({ body: String(i), inSight: true });
  const list = vi.spyOn(db, 'getAllNotes');
  await renderApp('/new-tab');
  await screen.findByText('4');
  await user.type(screen.getByRole('textbox'), 'todo: Buy milk{Enter}');
  expect(await screen.findByRole('link', { name: 'Buy milk' })).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(await db.getInSight()).toHaveLength(5);
  expect(list).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Start a TODO' }));
  const input = screen.getByRole('textbox');
  expect(input).toHaveFocus();
  await user.keyboard('Call home{Enter}');
  expect(await screen.findByRole('link', { name: 'Call home' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'See all (2)' })).toHaveAttribute('href', '/todos');
});

it('snoozes just the new tab entry, and undoes both snooze and completion', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  const task = await db.createNote({ body: 'Renew passport', initialTagNames: ['todo', 'travel'] });
  await renderApp('/new-tab');
  await user.click(await screen.findByRole('button', { name: 'Hide Renew passport until tomorrow' }));
  const link = () => screen.queryByRole('link', { name: 'Renew passport' });
  await waitFor(() => { expect(link()).toBeNull(); });
  expect(await db.getTodoPreview(Date.now())).toEqual({ total: 1, items: [] });
  expect((await db.getTodoPreview(Date.now() + 2 * 86_400_000)).items).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  await user.click(await screen.findByRole('checkbox', { name: 'Complete Renew passport' }));
  await waitFor(() => { expect(link()).toBeNull(); });
  expect((await db.getNote(task.id))?.archived).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('link', { name: 'Renew passport' })).toHaveAttribute('href', `/todos#${task.id}`);
  expect((await db.getNote(task.id))?.tags.map(tag => tag.name).sort()).toEqual(['TODO', 'travel']);
});

it('creates and completes tasks from the sidebar with ordinary notes excluded', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  await db.createNote({ body: 'Just a note' });
  await renderApp();
  await user.click(within(getSidebar()).getByRole('button', { name: 'TODO' }));
  expect(await screen.findByText('No open TODOs')).toBeVisible();
  expect(screen.queryByText('Just a note')).toBeNull();
  await user.type(screen.getByPlaceholderText('Add a TODO...'), 'Pay bill{Enter}');
  await user.click(await screen.findByRole('checkbox', { name: 'Complete Pay bill' }));
  expect(await screen.findByText('No open TODOs')).toBeVisible();
  expect(await db.getAllNotes()).toMatchObject([{ body: 'Just a note' }]);
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('checkbox', { name: 'Complete Pay bill' })).toBeVisible();
});

it('opens the exact TODO from a new tab even when titles match', async () => {
  const db = getTestDB();
  const task = await db.createNote({ title: 'Errand', body: 'Post letter', initialTagNames: ['TODO'] });
  await db.createNote({ title: 'Errand', body: 'Get stamps', initialTagNames: ['TODO'] });
  await renderApp(`/todos#${task.id}`);
  expect(await screen.findByRole('dialog', { name: 'Edit note' })).toBeVisible();
});

it('supports the Vivaldi TODO nickname', async () => {
  await renderApp('/share#todo=1&text=Buy%20bread');
  expect(await screen.findByRole('checkbox', { name: 'Complete Buy bread' })).toBeVisible();
  expect(window.location.pathname).toBe('/todos');
});

it('prioritizes reminders, rotates remaining slots and preserves reminders through Undo', async () => {
  const db = getTestDB();
  const now = Date.UTC(2026, 6, 1);
  const task = await db.createNote({ body: 'Call vet', initialTagNames: ['TODO', 'cats'] });
  await db.setReminder({ noteId: task.id, dueAtUtcMs: now, scheduledLocal: '2026-07-01T00:00', scheduledTimeZone: 'UTC' });
  for (let i = 0; i < 5; i++) await db.createNote({ body: String(i), initialTagNames: ['TODO'] });
  await db.createNote({ body: 'Recipe', initialTagNames: ['food'] });
  expect(await db.archiveTaggedNotes()).toMatchObject({ archivedNoteCount: 1 });
  const preview = await db.getTodoPreview(now);
  expect(preview.total).toBe(6);
  expect(preview.items).toHaveLength(3);
  expect(preview.items[0]?.id).toBe(task.id);
  expect(await db.getTodoPreview(now + 60_000)).toEqual(preview);
  const next = await db.getTodoPreview(now + 7_200_000);
  expect(next.items[0]?.id).toBe(task.id);
  expect(next.items).not.toEqual(preview.items);
  await db.updateTodo(task.id, { completed: true });
  expect(await db.getNextReminderDueAt()).toBeNull();
  expect(await db.surfaceDueReminders(now)).toBe(0);
  await db.updateTodo(task.id, { completed: false });
  expect(await db.surfaceDueReminders(now)).toBe(1);
  expect(await db.getReminderSummary()).toEqual({ unreadCount: 1 });
  await db.updateTodo(task.id, { completed: true });
  expect(await db.getReminderSummary()).toEqual({ unreadCount: 0 });
  expect(await db.getReminders()).toEqual([]);
});

it('does not complete a task after its tag was removed, and resets snooze on retagging', async () => {
  const db = getTestDB();
  const task = await db.createNote({ body: 'Read', initialTagNames: ['TODO'] });
  await db.updateTodo(task.id, { snoozedUntil: Date.now() + 3600000 });
  await db.removeTag(task.id, 'TODO');
  const response = await getTestApiFetch()(`/api/todos/${task.id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ completed: true }),
  });
  expect(response.status).toBe(409);
  await db.addTag(task.id, 'TODO');
  expect((await db.getTodoPreview(Date.now())).items).toHaveLength(1);
});

it('offers TODO on an existing note before any tasks exist and reuses the sidebar view', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  await db.createNote({ body: 'Make soup', initialTagNames: ['food'] });
  await renderApp();
  await user.click(screen.getByRole('button', { name: 'Label note' }));
  await user.click(screen.getByRole('checkbox', { name: 'TODO' }));
  expect(await screen.findByRole('checkbox', { name: 'Complete Make soup' })).toBeVisible();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Show notes tagged TODO' }));
  expect(await screen.findByPlaceholderText('Add a TODO...')).toBeVisible();
  expect(within(getSidebar()).getAllByRole('button', { name: 'TODO' })).toHaveLength(1);
  expect((await db.getTodoPreview(Date.now())).items).toMatchObject([{ label: 'Make soup' }]);
});

it('keeps archived tasks open with reminders and restores their archive state on completion undo', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  const task = await db.createNote({ body: 'Call dentist', initialTagNames: ['TODO'] });
  const due = Date.UTC(2040, 0, 1);
  await db.setReminder({ noteId: task.id, dueAtUtcMs: due, scheduledLocal: '2040-01-01T00:00', scheduledTimeZone: 'UTC' });
  await renderApp();
  await user.click(await screen.findByRole('button', { name: 'Archive note' }));
  await screen.findByText('Note archived');
  expect(await db.getAllNotes()).toEqual([]);
  expect(await db.getNextReminderDueAt()).toBe(due);
  expect((await db.getTodoPreview(Date.now())).items).toMatchObject([{ id: task.id }]);
  await user.click(within(getSidebar()).getByRole('button', { name: 'TODO' }));
  await user.click(await screen.findByRole('checkbox', { name: 'Complete Call dentist' }));
  await screen.findByText('No open TODOs');
  expect(await db.getNextReminderDueAt()).toBeNull();
  expect((await db.getTodoPreview(Date.now())).total).toBe(0);
  await user.click(await screen.findByRole('button', { name: 'Undo' }));
  await screen.findByRole('checkbox', { name: 'Complete Call dentist' });
  expect(await db.getNote(task.id)).toMatchObject({ archived: true, todoCompleted: false });
  expect(await db.getNextReminderDueAt()).toBe(due);
});

it('keeps the snooze when archiving and opens archived tasks from the new tab link', async () => {
  const db = getTestDB();
  const task = await db.createNote({ body: 'Collect parcel', initialTagNames: ['TODO'] });
  const until = Date.now() + 3600000;
  await db.updateTodo(task.id, { snoozedUntil: until });
  await db.archiveNotes([task.id]);
  expect(await db.getTodoPreview(Date.now())).toEqual({ total: 1, items: [] });
  expect((await db.getTodoPreview(until)).items).toMatchObject([{ id: task.id }]);
  await renderApp(`/todos#${task.id}`);
  expect(await screen.findByRole('dialog', { name: 'Edit note' })).toBeVisible();
});

it.each(['remove', 'rename', 'delete'])('resets completion on TODO tag %s and reapplication', async operation => {
  const db = getTestDB();
  const task = await db.createNote({ body: 'Reopen', initialTagNames: ['TODO'] });
  await db.updateTodo(task.id, { completed: true });
  if (operation === 'remove') await db.removeTag(task.id, 'TODO');
  if (operation === 'rename') await db.renameTag('TODO', 'done');
  if (operation === 'delete') await db.deleteTag(task.tags[0]?.id ?? -1);
  await db.addTag(task.id, 'TODO');
  expect(await db.getOpenTodos()).toMatchObject([{ id: task.id, archived: true, todoCompleted: false }]);
});
