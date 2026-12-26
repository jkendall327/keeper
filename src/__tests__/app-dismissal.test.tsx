import { expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getNoteCardByText, getTestDB, renderApp, TestEventSource } from './app-test-utils.tsx';

async function selectAll(user: ReturnType<typeof userEvent.setup>) {
  act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await user.keyboard('{Control>}a{/Control}');
}

it('closes the label menu with Escape and returns to its button', async () => {
  const user = userEvent.setup();
  await getTestDB().createNote({ body: 'Label me' });
  await renderApp();
  await screen.findByText('Label me');
  const button = within(getNoteCardByText('Label me')).getByRole('button', { name: 'Label note' });
  await user.click(button);
  expect(screen.getByPlaceholderText('Enter label name')).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByPlaceholderText('Enter label name')).toBeNull();
  expect(button).toHaveFocus();
});

it('does not reopen the bulk label menu on the next selection', async () => {
  const user = userEvent.setup();
  const note = await getTestDB().createNote({ body: 'First' });
  await renderApp();
  await screen.findByText('First');
  await selectAll(user);
  await user.click(screen.getByTitle('Label'));
  expect(screen.getByPlaceholderText('Enter label name')).toBeVisible();
  await getTestDB().trashNote(note.id);
  await getTestDB().createNote({ body: 'Second' });
  act(() => { TestEventSource.instances.at(-1)?.emit('refresh'); });
  await screen.findByText('Second');
  await waitFor(() => { expect(screen.queryByText('1 selected')).toBeNull(); });
  await selectAll(user);
  expect(screen.getByText('1 selected')).toBeVisible();
  expect(screen.queryByPlaceholderText('Enter label name')).toBeNull();
});

it('keeps the cursor in the search field after clearing it', async () => {
  const user = userEvent.setup();
  await renderApp();
  const search = screen.getByRole('textbox', { name: 'Search notes' });
  await user.type(search, 'plans');
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(search).toHaveValue('');
  expect(search).toHaveFocus();
});

it('closes settings with Escape from anywhere and returns to the button that opened it', async () => {
  const user = userEvent.setup();
  await renderApp();
  const open = screen.getByRole('button', { name: 'Open settings' });
  await user.click(open);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(open).toHaveFocus();
  await user.click(open);
  await user.click(screen.getByLabelText('OpenRouter API Key'));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(open).toHaveFocus();
});

it('closes the export window with Escape without dropping the selection', async () => {
  const user = userEvent.setup();
  await getTestDB().createNote({ body: 'Export me' });
  await renderApp();
  await screen.findByText('Export me');
  await selectAll(user);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Export notes' })).toBeNull();
  expect(screen.getByText('1 selected')).toBeVisible();
});

it('does not select a note when a second finger starts a pinch', async () => {
  await getTestDB().createNote({ body: 'Pinch me' });
  await renderApp();
  await screen.findByText('Pinch me');
  const card = getNoteCardByText('Pinch me');
  const one = { clientX: 10, clientY: 10 };
  fireEvent.touchStart(card, { touches: [one] });
  fireEvent.touchStart(card, { touches: [one, { clientX: 90, clientY: 90 }] });
  fireEvent.touchEnd(card, { touches: [] });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
  expect(card).toHaveAttribute('aria-pressed', 'false');
});
