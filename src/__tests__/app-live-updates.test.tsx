import { expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { getSidebar, getTestApiFetch, getTestDB, renderApp, TestEventSource } from './app-test-utils.tsx';

it('reopens the event stream after the server refuses a reconnect', async () => {
  await renderApp();
  const first = TestEventSource.instances.at(-1);
  if (first === undefined) throw new Error('Missing event stream');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    // A proxy answering 502 during a restart closes an EventSource for good.
    first.readyState = 2;
    act(() => { first.emit('error'); });
    await getTestDB().createNote({ body: 'Written during the restart' });
    act(() => { vi.advanceTimersByTime(10_000); });
  } finally {
    vi.useRealTimers();
  }
  expect(TestEventSource.instances).toHaveLength(2);
  act(() => { TestEventSource.instances.at(-1)?.emit('open'); });
  expect(await screen.findByText('Written during the restart')).toBeVisible();
});

it('keeps one event stream open while moving between views', async () => {
  await getTestDB().createNote({ body: 'Tagged', initialTagNames: ['work'] });
  await renderApp();
  for (const [name, path] of [['Archive', '/archive'], ['work', '/tag/work'], ['Inbox', '/inbox']] as const) {
    const link = Array.from(getSidebar().querySelectorAll('button')).find(button => button.textContent.includes(name));
    if (link === undefined) throw new Error(`Missing ${name}`);
    fireEvent.click(link);
    await waitFor(() => { expect(window.location.pathname).toBe(path); });
  }
  expect(TestEventSource.instances).toHaveLength(1);
});

it('keeps the last results on screen while the next search loads', async () => {
  await getTestDB().createNote({ body: 'horse riding' });
  const api = getTestApiFetch();
  let release = () => { /* Replaced by the synchronous promise executor. */ };
  let gate = Promise.resolve();
  await renderApp('/inbox', async (input, init) => {
    if (typeof input === 'string' && input.startsWith('/api/search')) await gate;
    return api(input, init);
  });
  await screen.findByText('horse riding');
  const search = screen.getByRole('textbox', { name: 'Search notes' });
  const hold = () => { gate = new Promise(resolve => { release = resolve; }); };

  hold();
  fireEvent.change(search, { target: { value: 'horse' } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.queryByText('No results found')).toBeNull();
  release();
  expect(await screen.findByText('1 result')).toBeVisible();

  hold();
  fireEvent.change(search, { target: { value: 'horse r' } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.queryByText('No results found')).toBeNull();
  expect(document.querySelectorAll('[data-note-id]')).toHaveLength(1);
  release();

  hold();
  fireEvent.change(search, { target: { value: 'zebra' } });
  release();
  expect(await screen.findByText('No results found')).toBeVisible();
  expect(document.querySelectorAll('[data-note-id]')).toHaveLength(0);
});

it('reports a share that could not be saved and leaves it in the address for a retry', async () => {
  vi.spyOn(getTestDB(), 'createNote').mockRejectedValueOnce(new Error('Disk full'));
  await renderApp('/share?text=Remember%20this');
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save note');
  expect(window.location.pathname + window.location.search).toBe('/share?text=Remember%20this');
});

it('keeps a shuffled order after opening and closing a note', async () => {
  for (let i = 0; i < 6; i++) await getTestDB().createNote({ body: `Card ${String(i)}` });
  await renderApp();
  await screen.findByText('Card 0');
  const order = () => Array.from(document.querySelectorAll('[data-note-id]'), card => card.getAttribute('data-note-id'));
  const original = order();
  fireEvent.click(screen.getByRole('button', { name: 'Shuffle notes' }));
  const shuffled = order();
  expect(shuffled).not.toEqual(original);
  fireEvent.click(screen.getByText('Card 3'));
  await screen.findByRole('dialog', { name: 'Edit note' });
  expect(order()).toEqual(shuffled);
  fireEvent.keyDown(screen.getByPlaceholderText('Note'), { key: 'Escape' });
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Edit note' })).toBeNull(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(order()).toEqual(shuffled);
});
