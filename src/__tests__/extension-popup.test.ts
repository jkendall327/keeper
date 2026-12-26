import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { getTestDB } from './app-test-utils.tsx';
import { startExtension } from './extension-test-utils.ts';

// Mount only the markup. Loading the head would request extension assets from the test server.
const popupHtml = readFileSync('extension/popup.html', 'utf8');
const popupBody = popupHtml.slice(popupHtml.indexOf('<body>') + '<body>'.length, popupHtml.indexOf('</body>'));
const popupScript = readFileSync('extension/popup.js', 'utf8');

function mountPopup(ext: Awaited<ReturnType<typeof startExtension>>, current = 'page') {
  document.body.innerHTML = popupBody;
  const tabs = [
    { index: 0, url: 'https://example.org/left' },
    { index: 1, active: true, title: 'Current page', url: 'https://example.org/' + current },
    { index: 2, url: 'chrome://settings' },
    { index: 3, url: 'https://example.org/right' },
  ];
  runInNewContext(popupScript, {
    chrome: { ...ext.popup, tabs: { query: () => Promise.resolve(tabs) } },
    document, window, URL, navigator, crypto,
    requestAnimationFrame: (callback: () => void) => { callback(); },
  });
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Quick note' });
}

async function openPopup(...args: Parameters<typeof mountPopup>) {
  const editor = mountPopup(...args);
  await screen.findByText(/^\d\/5$/);
  return editor;
}

it('focuses the editor, keeps plain Enter for new lines and submits with Ctrl/Cmd+Enter', async () => {
  const db = getTestDB();
  const editor = await openPopup(await startExtension());
  expect(editor).toHaveAttribute('autofocus');
  expect(editor).toHaveAttribute('aria-describedby', 'quickNoteHint');
  window.dispatchEvent(new Event('focus'));
  expect(document.activeElement).toBe(editor);
  fireEvent.input(editor, { target: { value: 'A multiline note' } });
  expect(fireEvent.keyDown(editor, { key: 'Enter' })).toBe(true);
  expect(await db.getAllNotes()).toHaveLength(0);
  expect(fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true })).toBe(false);
  await screen.findByText('Note saved');
  expect(editor.value).toBe('');
  expect(document.activeElement).toBe(editor);
  expect(await db.getAllNotes()).toMatchObject([{ body: 'A multiline note', pinned: false }]);

  const pin = screen.getByText('Pin');
  const sight = screen.getByText('In sight');
  pin.click();
  sight.click();
  fireEvent.input(editor, { target: { value: 'Mac shortcut' } });
  fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
  await screen.findByText('1/5');
  expect(await db.getInSight()).toMatchObject([{ body: 'Mac shortcut', pinned: true }]);
  expect(pin).toHaveAttribute('aria-pressed', 'false');
  expect(sight).toHaveAttribute('aria-pressed', 'false');
});

it('restores the original attached page and tags across tabs, saves a TODO and undoes into the editor', async () => {
  const db = getTestDB();
  await db.createNote({ body: 'seed', initialTagNames: ['reading', 'dev'] });
  const ext = await startExtension();
  const editor = await openPopup(ext);
  fireEvent.input(editor, { target: { value: 'todo: Try this' } });
  screen.getByText('Attach').click();
  screen.getByText('Tags').click();
  (await screen.findByText('reading')).click();
  screen.getByText('dev').click();
  await db.renameTag('dev', 'work');
  const reopened = await openPopup(ext, 'different');
  expect(reopened.value).toBe('todo: Try this');
  screen.getByText('Save TODO').click();
  await screen.findByText('TODO saved');
  const tasks = await db.getOpenTodos();
  expect(tasks).toMatchObject([{ title: 'Current page', body: 'Try this\n\nhttps://example.org/page' }]);
  expect(tasks[0]?.tags.map(tag => tag.name).sort()).toEqual(['TODO', 'reading', 'work']);
  expect(await ext.popup.storage.session.get()).toEqual({});
  screen.getByText('Undo').click();
  await screen.findByText('Moved to Trash');
  expect(await db.getOpenTodos()).toEqual([]);
  expect(reopened.value).toBe('todo: Try this');
  expect(screen.getByText('Save TODO')).toBeEnabled();
});

it('keeps a rejected draft if the last In sight slot fills, and retries without losing text', async () => {
  const db = getTestDB();
  const ext = await startExtension();
  const editor = await openPopup(ext);
  fireEvent.input(editor, { target: { value: 'Unfinished' } });
  screen.getByText('In sight').click();
  for (let i = 0; i < 5; i++) await db.createNote({ body: String(i), inSight: true });
  screen.getByText('Save note').click();
  await screen.findByText(/In sight is full/);
  expect(await db.getAllNotes()).toHaveLength(5);
  const restored = await openPopup(ext);
  expect(restored.value).toBe('Unfinished');
  screen.getByText('In sight').click();
  ext.api.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  screen.getByText('Save note').click();
  (await screen.findByText('Retry')).click();
  await screen.findByText('Note saved');
  expect(await db.getAllNotes()).toHaveLength(6);
  expect(await db.getInSight()).toHaveLength(5);
});

it('counts tabs with URLs, retries the failed subset and undoes the whole batch without touching the draft', async () => {
  const db = getTestDB();
  const ext = await startExtension();
  const editor = await openPopup(ext);
  fireEvent.input(editor, { target: { value: 'Separate draft' } });
  screen.getByText('Save tabs').click();
  const inclusive = screen.getByText('Current tab and tabs to the right');
  expect(inclusive).toHaveTextContent('right 3');
  ext.api.mockResolvedValueOnce(new Response(null, { status: 503 }));
  inclusive.click();
  (await screen.findByText('Retry failed')).click();
  await screen.findByText('Saved 3 tabs as separate notes');
  expect((await db.getAllNotes()).map(n => n.body)).toEqual([
    'https://example.org/page', 'https://example.org/right', 'chrome://settings',
  ]);
  screen.getByText('Undo').click();
  await screen.findByText('Moved to Trash');
  expect(await db.getAllNotes()).toEqual([]);
  expect(editor.value).toBe('Separate draft');
});

it('appends typing that starts before the stored draft has loaded', async () => {
  const ext = await startExtension();
  const editor = await openPopup(ext);
  fireEvent.input(editor, { target: { value: 'First thought' } });
  screen.getByText('Pin').click();

  const early = mountPopup(ext);
  fireEvent.input(early, { target: { value: ', continued' } });
  await screen.findByText(/^\d\/5$/);
  expect(early.value).toBe('First thought, continued');
  expect(screen.getByText('Pin')).toHaveAttribute('aria-pressed', 'true');

  expect((await openPopup(ext)).value).toBe('First thought, continued');
});

it('still answers the popup when recording an error fails', async () => {
  const db = getTestDB();
  const ext = await startExtension();
  await openPopup(ext);
  const set = vi.spyOn(ext.popup.storage.local, 'set').mockRejectedValue(new Error('Disk full'));
  screen.getByText('Save tabs').click();
  ext.api.mockResolvedValueOnce(new Response(null, { status: 503 }));
  screen.getByText('Current tab and tabs to the right').click();
  (await screen.findByText('Retry failed')).click();
  await screen.findByText('Saved 3 tabs as separate notes');
  expect(set).toHaveBeenCalled();
  screen.getByText('Undo').click();
  await screen.findByText('Moved to Trash');
  expect(await db.getAllNotes()).toEqual([]);
});
