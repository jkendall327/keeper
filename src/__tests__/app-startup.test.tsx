import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { focusManager } from '@tanstack/react-query';
import { createHttpClient } from '../db/db-client';
import { KeeperServicesProvider } from '../KeeperServicesProvider';
import { getTestApiFetch, getTestDB, TestEventSource } from './app-test-utils';

function deferred() {
  let resolve = () => { /* Replaced by the synchronous promise executor. */ };
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function renderWithFetch(apiFetch: typeof fetch) {
  window.history.replaceState({}, '', '/inbox');
  const { default: App } = await import('../App');
  // eslint-disable-next-line @typescript-eslint/require-await
  await act(async () => {
    render(
      <KeeperServicesProvider value={{ apiFetch, client: createHttpClient(apiFetch) }}>
        <App />
      </KeeperServicesProvider>,
    );
  });
}

it('starts tags, settings, and inbox requests before any of them finishes', async () => {
  const apiFetch = getTestApiFetch();
  const gate = deferred();
  const started = new Set<string>();
  const fetchWithGate: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    started.add(url);
    await gate.promise;
    return apiFetch(input, init);
  };

  try {
    await renderWithFetch(fetchWithGate);
    await waitFor(() => {
      expect(started).toEqual(new Set(['/api/tags', '/api/settings', '/api/notes']));
    });
    expect(screen.getByRole('status', { name: 'Loading Keeper' })).toBeVisible();
  } finally {
    await act(async () => { gate.resolve(); await gate.promise; });
  }
  expect(await screen.findByPlaceholderText('Take a note...')).toBeVisible();
  expect(screen.queryByRole('status', { name: 'Loading Keeper' })).not.toBeInTheDocument();
});

it('keeps the inbox visible while stale data refreshes after regaining focus', async () => {
  await getTestDB().createNote({ body: 'Visible before resuming' });
  const apiFetch = getTestApiFetch();
  const gate = deferred();
  const refreshed = new Set<string>();
  let blockRefresh = false;
  const fetchWithGate: typeof fetch = async (input, init) => {
    if (blockRefresh) {
      refreshed.add(input instanceof Request ? input.url : input.toString());
      await gate.promise;
    }
    return apiFetch(input, init);
  };

  try {
    await renderWithFetch(fetchWithGate);
    expect(await screen.findByText('Visible before resuming')).toBeVisible();
    await getTestDB().createNote({ body: 'Added while away' });
    focusManager.setFocused(false);
    const resumedAt = Date.now() + 6 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(resumedAt);
    blockRefresh = true;
    // eslint-disable-next-line @typescript-eslint/require-await
    await act(async () => { focusManager.setFocused(true); });
    await waitFor(() => {
      expect(refreshed.has('/api/notes')).toBe(true);
      expect(refreshed.has('/api/tags')).toBe(true);
      expect(refreshed.has('/api/settings')).toBe(true);
    });
    expect(screen.getByText('Visible before resuming')).toBeVisible();
    expect(screen.getByPlaceholderText('Take a note...')).toBeVisible();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading Keeper' })).not.toBeInTheDocument();
  } finally {
    await act(async () => { gate.resolve(); await gate.promise; });
    focusManager.setFocused(undefined);
  }
  expect(await screen.findByText('Added while away')).toBeVisible();
});

it('retries a failed cold start without reloading or downloading the inbox again', async () => {
  const api = getTestApiFetch();
  const requests: string[] = [];
  await getTestDB().createNote({ body: 'Available after retry' });
  await renderWithFetch((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const firstAttempt = !requests.includes(url);
    requests.push(url);
    if (url === '/api/settings' && firstAttempt) return Promise.reject(new TypeError('Disconnected'));
    return api(input, init);
  });
  const retry = await screen.findByRole('button', { name: 'Try again' });
  fireEvent.click(retry);
  expect(await screen.findByText('Available after retry')).toBeVisible();
  expect(requests.filter(url => url === '/api/settings')).toHaveLength(2);
  expect(requests.filter(url => url === '/api/notes')).toHaveLength(1);
});

it('catches up on edits missed while the phone was suspended', async () => {
  await renderWithFetch(getTestApiFetch());
  await screen.findByPlaceholderText('Take a note...');
  const stream = TestEventSource.instances.at(-1);
  act(() => { stream?.emit('error'); });
  await getTestDB().createNote({ body: 'From desktop', inSight: true });
  act(() => { stream?.emit('open'); });
  expect(await screen.findByRole('region', { name: 'In sight' })).toHaveTextContent('From desktop');
});

it('keeps the mobile caption and picked image together through a failed upload and retry', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 768px)', media: query,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  const api = getTestApiFetch();
  let failed = false;
  await renderWithFetch((input, init) => {
    if (init?.method === 'POST' && input === '/api/notes' && !failed) {
      failed = true;
      return Promise.reject(new TypeError('Disconnected'));
    }
    return api(input, init);
  });
  const input = await screen.findByPlaceholderText('Take a note...');
  expect(input).not.toHaveFocus();
  fireEvent.change(input, { target: { value: 'On the trail' } });
  const image = new File(['summit'], 'mountain.jpg', { type: 'image/jpeg' });
  fireEvent.change(screen.getByLabelText('Choose images'), { target: { files: [image] } });
  fireEvent.blur(input);
  expect(await getTestDB().getAllNotes()).toEqual([]);
  const save = screen.getByRole('button', { name: 'Save note' });
  fireEvent.click(save);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save note');
  expect(input).toHaveValue('On the trail');
  expect(screen.getByAltText('mountain.jpg')).toBeVisible();
  fireEvent.click(save);
  await waitFor(() => { expect(input).toHaveValue(''); });
  const notes = await getTestDB().getAllNotes();
  expect(notes).toHaveLength(1);
  expect(notes[0]?.body).toMatch(/^On the trail\n\n!\[Image\]\(media:\/\//);
  expect(await getTestDB().getInSight()).toEqual([]);
});
