import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { focusManager } from '@tanstack/react-query';
import { createHttpClient } from '../db/db-client';
import { KeeperServicesProvider } from '../KeeperServicesProvider';
import { getTestApiFetch, getTestDB } from './app-test-utils';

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
