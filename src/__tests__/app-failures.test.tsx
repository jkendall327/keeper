import { expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getNoteCardByText, getTestApiFetch, getTestDB, renderApp } from './app-test-utils.tsx';

function failing(path: RegExp): typeof fetch {
  const fetchFn = getTestApiFetch();
  return (input, init) => init?.method !== undefined && init.method !== 'GET' && path.test(input as string)
    ? Promise.reject(new TypeError('Failed to fetch'))
    : fetchFn(input, init);
}

const FAILED = 'Couldn’t save changes.';

it.each([
  ['Pin note', /\/pin$/],
  ['Archive note', /\/archive$/],
  ['Delete note', /\/trash$/],
])('says when "%s" fails and keeps the note', async (name, path) => {
  await getTestDB().createNote({ body: 'Stay' });
  await renderApp('/inbox', failing(path));
  await screen.findByText('Stay');
  await userEvent.click(within(getNoteCardByText('Stay')).getByRole('button', { name }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED);
  expect(screen.getByText('Stay')).toBeVisible();
});

it('reports a failed change while the browser is offline instead of waiting silently', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await getTestDB().createNote({ body: 'Stay' });
  await renderApp('/inbox', failing(/\/pin$/));
  window.dispatchEvent(new Event('offline'));
  await screen.findByText('Stay');
  try {
    await userEvent.click(within(getNoteCardByText('Stay')).getByRole('button', { name: 'Pin note' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(FAILED);
  } finally {
    window.dispatchEvent(new Event('online'));
  }
});

it('says when a label fails and keeps what was typed', async () => {
  await getTestDB().createNote({ body: 'Stay' });
  await renderApp('/inbox', failing(/\/tags$/));
  await screen.findByText('Stay');
  await userEvent.click(within(getNoteCardByText('Stay')).getByRole('button', { name: 'Label note' }));
  await userEvent.type(screen.getByPlaceholderText('Enter label name'), 'work{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED);
  expect(screen.getByPlaceholderText('Enter label name')).toHaveValue('work');
});

it('keeps a tag it could not delete', async () => {
  await getTestDB().createNote({ body: 'Stay', initialTagNames: ['work'] });
  await renderApp('/inbox', failing(/\/api\/tags\//));
  await userEvent.click(await screen.findByRole('button', { name: 'Delete tag work' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(FAILED);
  expect(screen.getByRole('button', { name: 'Delete tag work' })).toBeVisible();
});

it('says when a pasted image could not be added', async () => {
  await getTestDB().createNote({ body: 'Stay' });
  await renderApp('/inbox', failing(/\/api\/media/));
  await userEvent.click(await screen.findByText('Stay'));
  const editor = await screen.findByPlaceholderText('Note');
  const file = new File(['image'], 'photo.png', { type: 'image/png' });
  fireEvent.paste(editor, { clipboardData: { items: [{ type: file.type, getAsFile: () => file }] } });
  await waitFor(() => { expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t add image.'); });
  expect(editor).toHaveValue('Stay');
});
