import { expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getTestApiFetch, getTestDB, renderApp, setTestVisibilityState, TestEventSource } from './app-test-utils.tsx';

it('can turn expiry off and restart a full week from the new tab clock', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  const note = await db.createNote({ body: 'A favourite', inSight: true });
  await renderApp('/new-tab');
  await user.click(await screen.findByText('7d'));
  await user.click(screen.getByRole('button', { name: 'Keep until removed' }));
  const permanent = await screen.findByText('No expiry');
  expect(await db.getInSight()).toMatchObject([{ id: note.id, expiresAt: null }]);
  await user.click(permanent);
  const start = Date.now();
  await user.click(screen.getByRole('button', { name: 'Expire in 7 days' }));
  expect(await screen.findByText('7d')).toBeVisible();
  expect((await db.getInSight())[0]?.expiresAt).toBeGreaterThanOrEqual(start + 7 * 86_400_000);
  await user.click(screen.getByText('7d'));
  await user.click(screen.getByRole('button', { name: 'Renew for 7 days' }));
  expect(await db.getInSight()).toHaveLength(1);
});

it('renders only the five selected notes, captures a pinned replacement and leaves focus alone', async () => {
  const db = getTestDB();
  const user = userEvent.setup();
  for (let i = 0; i < 5; i++) await db.createNote({ body: `Note ${String(i)}`, inSight: true });
  await db.createNote({ body: 'Hidden', pinned: true });
  const list = vi.spyOn(db, 'getAllNotes');
  await renderApp('/new-tab');
  expect(await screen.findByText('Note 0')).toBeVisible();
  expect(screen.queryByText('Hidden')).toBeNull();
  expect(list).not.toHaveBeenCalled();
  const input = screen.getByRole('textbox');
  expect(input).toHaveAttribute('spellcheck', 'true');
  expect(input).not.toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Pin in Keeper' }));
  await user.type(input, 'Buy a frame{Enter}');
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: 'Note 2' }));
  expect(await screen.findByText('Buy a frame')).toBeVisible();
  expect(screen.queryByText('Note 2')).toBeNull();
  expect(screen.getAllByText('7d')).toHaveLength(5);
  expect(await db.getInSight()).toHaveLength(5);
  expect((await db.getAllNotes()).map(n => n.body)).toContain('Note 2');
  expect((await db.getAllNotes())[0]).toMatchObject({ pinned: true, body: 'Buy a frame' });
  expect(input).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Pin in Keeper' })).toHaveAttribute('aria-pressed', 'false');
});

it('shows pasted and linked pictures on the new tab page', async () => {
  await getTestDB().createNote({ body: '![A hill](media://aaaa-aaaa)', inSight: true });
  await getTestDB().createNote({ body: 'https://example.com/view.jpg', inSight: true });
  await renderApp('/new-tab');
  expect(await screen.findByAltText('A hill')).toHaveAttribute('src', '/api/media/aaaa-aaaa');
  expect(screen.getByAltText('Image note')).toHaveAttribute('src', 'https://example.com/view.jpg');
});

it('pastes a picture without text, saves its bytes and opens a larger preview', async () => {
  const user = userEvent.setup();
  await renderApp('/new-tab');
  const file = new File(['picture'], 'hill.png', { type: 'image/png' });
  fireEvent.paste(document.body, {
    clipboardData: { items: [{ type: file.type, getAsFile: () => file }], getData: () => '' },
  });
  expect(await screen.findByAltText('hill.png')).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveFocus();
  await user.keyboard('{Enter}');
  const picture = await screen.findByAltText('Image');
  const [note] = await getTestDB().getInSight();
  if (note === undefined) throw new Error('Missing image note');
  const [media] = await getTestDB().getMediaForNote(note.id);
  if (media === undefined) throw new Error('Missing attachment');
  expect(note.body).toBe(`![Image](media://${media.id})`);
  expect(picture).toHaveAttribute('src', `/api/media/${media.id}`);
  const response = await getTestApiFetch()(`/api/media/${media.id}`);
  expect(await response.text()).toBe('picture');
  await user.click(picture);
  expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeVisible();
});

it('keeps picked and dropped images in a single draft through cancellation and replacement', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  for (let i = 0; i < 5; i++) await db.createNote({ body: `Slot ${String(i)}`, inSight: true });
  await renderApp('/new-tab');
  await screen.findByText('Slot 0');
  const first = new File(['first'], 'first.png', { type: 'image/png' });
  const second = new File(['second'], 'second.jpg', { type: 'image/jpeg' });
  await user.upload(screen.getByLabelText('Choose images'), [first, second]);
  await user.click(screen.getByRole('button', { name: 'Remove second.jpg' }));
  expect(screen.queryByAltText('second.jpg')).toBeNull();
  fireEvent.drop(screen.getByRole('main'), { dataTransfer: { files: [second] } });
  await user.click(screen.getByRole('button', { name: 'Pin in Keeper' }));
  await user.type(screen.getByRole('textbox'), 'Summer{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(screen.getByAltText('first.png')).toBeVisible();
  expect(screen.getByAltText('second.jpg')).toBeVisible();
  expect(await db.getAllNotes()).toHaveLength(5);
  await user.click(screen.getByRole('button', { name: 'Keep in sight' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Slot 1' }));
  expect(await screen.findByText('Summer')).toBeVisible();
  const notes = await db.getInSight();
  expect(notes).toHaveLength(5);
  const note = notes.find(n => n.body.startsWith('Summer'));
  if (note === undefined) throw new Error('Missing captioned note');
  expect(note.pinned).toBe(true);
  expect(await db.getMediaForNote(note.id)).toHaveLength(2);
  expect(screen.queryByAltText('first.png')).toBeNull();
});

it('prefers the original GIF address over a static PNG from a browser copy', async () => {
  const user = userEvent.setup();
  await getTestDB().updateAppSettings({ linkPreviewFetchEnabled: false });
  await renderApp('/new-tab');
  const still = new File(['still'], 'image.png', { type: 'image/png' });
  const url = 'https://example.com/loop.gif?x=1&y=2';
  fireEvent.paste(document.body, {
    clipboardData: {
      items: [{ type: still.type, getAsFile: () => still }],
      getData: (type: string) => type === 'text/html' ? '<img src="https://example.com/loop.gif?x=1&amp;y=2">' : '',
    },
  });
  expect(await screen.findByAltText('GIF')).toHaveAttribute('src', url);
  expect(screen.queryByAltText('image.png')).toBeNull();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('listitem')).toBeVisible();
  expect(within(screen.getByRole('listitem')).getByAltText('GIF')).toHaveAttribute('src', url);
  expect(await getTestDB().getInSight()).toMatchObject([{ body: `![GIF](${url})` }]);
});

it('stores the original GIF file intact when the clipboard supplies one', async () => {
  const user = userEvent.setup();
  await renderApp('/new-tab');
  const frames = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAAKAAAALAAAAAABAAEAAAICRAEAIfkEAAoAAAAsAAAAAAEAAQAAAgJMAQA7'), c => c.charCodeAt(0));
  const file = new File([frames], 'blink.gif', { type: 'image/gif' });
  fireEvent.paste(document.body, { clipboardData: { items: [{ type: file.type, getAsFile: () => file }] } });
  expect(await screen.findByAltText('blink.gif')).toBeVisible();
  await user.keyboard('{Enter}');
  const saved = await screen.findByAltText('Image');
  const response = await getTestApiFetch()(saved.getAttribute('src') ?? '');
  expect(response.headers.get('content-type')).toBe('image/gif');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(frames);
});

it('loads only the two previews once and catches up when a hidden tab returns', async () => {
  const db = getTestDB();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  await db.createNote({ body: 'Timed photo', inSight: true });
  await db.createNote({ body: 'First task', initialTagNames: ['TODO'] });
  const fetch = vi.fn(getTestApiFetch());
  const requests = () => fetch.mock.calls.map(([input]) => input instanceof Request ? input.url : input.toString()).sort();
  await renderApp('/new-tab', fetch);
  expect(await screen.findByText('Timed photo')).toBeVisible();
  expect(await screen.findByText('First task')).toBeVisible();
  expect(requests()).toEqual(['/api/in-sight', '/api/todos']);

  const changeVisibility = (state: DocumentVisibilityState) => {
    setTestVisibilityState(state);
    act(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  };
  changeVisibility('hidden');
  clock.mockReturnValue(now + 8 * 86_400_000);
  await db.createNote({ body: 'Second task', initialTagNames: ['TODO'] });
  await db.createNote({ body: 'New photo', inSight: true });
  changeVisibility('visible');
  expect(await screen.findByText('New photo')).toBeVisible();
  expect(screen.queryByText('Timed photo')).toBeNull();
  expect(await screen.findByText('Second task')).toBeVisible();
  expect(requests()).toEqual(['/api/in-sight', '/api/in-sight', '/api/todos', '/api/todos']);
  expect(TestEventSource.instances).toHaveLength(0);
});
