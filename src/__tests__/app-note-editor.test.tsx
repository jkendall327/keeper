import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getNoteCardByText, getTestApiFetch, getTestDB, renderApp, TestEventSource } from './app-test-utils.tsx';

const editor = () => screen.getByRole('dialog', { name: 'Edit note' });
const bodyInput = () => screen.getByPlaceholderText('Note');

function refreshFromServer() {
  act(() => { TestEventSource.instances.at(-1)?.emit('refresh'); });
}

/** Holds note edits until released, as a slow connection would. */
function slowEdits() {
  const api = getTestApiFetch();
  let release = () => { /* Replaced by the synchronous promise executor. */ };
  const gate = new Promise<void>(resolve => { release = resolve; });
  const edits: string[] = [];
  const apiFetch: typeof fetch = async (input, init) => {
    if (typeof input === 'string' && /^\/api\/notes\/[^/]+$/.test(input) && init?.method !== undefined && init.method !== 'GET') {
      edits.push(input);
      await gate;
    }
    return api(input, init);
  };
  return { apiFetch, edits, release: () => { release(); } };
}

describe('saving from the note editor', () => {
  it('saves every checkbox ticked while an earlier save is in flight', async () => {
    const note = await getTestDB().createNote({
      body: '- [ ] One\n- [ ] Two\n- [ ] Three\n\n![Map](https://example.com/map.png)',
    });
    const { apiFetch, edits, release } = slowEdits();
    await renderApp('/inbox', apiFetch);
    fireEvent.click(await screen.findByText('One'));
    for (const index of [0, 1, 2]) {
      const box = within(editor()).getAllByRole('checkbox')[index];
      if (box === undefined) throw new Error('Missing checkbox');
      fireEvent.click(box);
    }
    await waitFor(() => { expect(edits).toHaveLength(1); });
    await act(async () => { release(); await Promise.resolve(); });

    await waitFor(async () => {
      expect((await getTestDB().getNote(note.id))?.body.match(/\[x\]/g)).toHaveLength(3);
    });
    // Let any queued save finish before checking that none of them collided.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(edits).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an unsaved draft open when another device archives the note', async () => {
    const user = userEvent.setup();
    const note = await getTestDB().createNote({ body: 'Shopping' });
    await renderApp();
    await user.click(await screen.findByText('Shopping'));
    await user.type(bodyInput(), ' and errands');
    await getTestDB().archiveNotes([note.id]);
    refreshFromServer();
    await waitFor(() => { expect(document.querySelector('[data-note-id]')).toBeNull(); });

    expect(bodyInput()).toHaveValue('Shopping and errands');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Edit note' })).toBeNull(); });
    expect(await getTestDB().getNote(note.id)).toMatchObject({ body: 'Shopping and errands', archived: true });
  });

  it('still closes an untouched note that leaves the view', async () => {
    const note = await getTestDB().createNote({ body: 'Shopping' });
    await renderApp();
    fireEvent.click(await screen.findByText('Shopping'));
    expect(editor()).toBeVisible();
    await getTestDB().archiveNotes([note.id]);
    refreshFromServer();
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Edit note' })).toBeNull(); });
  });

  it('does not rewrite a note that was only opened, even if it ends in a blank line', async () => {
    const user = userEvent.setup();
    const note = await getTestDB().createNote({ body: 'Shopping\n' });
    await renderApp();
    await user.click(await screen.findByText('Shopping'));
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Edit note' })).toBeNull(); });
    expect(await getTestDB().getNote(note.id)).toMatchObject({ body: 'Shopping\n', revision: note.revision });
  });

  it('keeps the latest text when a note is moved to Trash and restored', async () => {
    const user = userEvent.setup();
    const note = await getTestDB().createNote({ body: 'Draft' });
    await renderApp();
    await user.click(await screen.findByText('Draft'));
    await user.type(bodyInput(), ' with changes');
    await user.click(within(editor()).getByRole('button', { name: 'Delete note' }));
    await screen.findByText('Note moved to Trash');
    expect(await getTestDB().getNote(note.id)).toMatchObject({ trashed: true, body: 'Draft with changes' });
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Draft with changes')).toBeVisible();
  });

  it.each([
    ['closing', 'Close note', 'addTag'],
    ['archiving', 'Archive note', 'toggleArchiveNote'],
    ['deleting', 'Delete note', 'trashNote'],
  ] as const)('says so and stays open when %s fails', async (_action, button, method) => {
    const user = userEvent.setup();
    await getTestDB().createNote({ body: 'Keep me' });
    await renderApp();
    await user.click(await screen.findByText('Keep me'));
    if (method === 'addTag') await user.type(screen.getByPlaceholderText('Add tag...'), 'later');
    const failure = vi.spyOn(getTestDB(), method).mockRejectedValueOnce(new Error('Disk full'));
    await user.click(within(editor()).getByRole('button', { name: button }));
    expect(await within(editor()).findByRole('alert')).toHaveTextContent('Unable to save this note');
    failure.mockRestore();
    await user.click(within(editor()).getByRole('button', { name: button }));
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Edit note' })).toBeNull(); });
  });

  it('creates one copy when Save as a copy is pressed twice', async () => {
    const user = userEvent.setup();
    const note = await getTestDB().createNote({ body: 'Shopping' });
    await renderApp();
    await user.click(await screen.findByText('Shopping'));
    await user.type(bodyInput(), ' desktop');
    await getTestDB().updateNote({ id: note.id, body: 'Shopping phone' });
    await user.click(screen.getByRole('button', { name: 'Close note' }));
    const copy = await screen.findByRole('button', { name: 'Save as a copy' });
    fireEvent.click(copy);
    fireEvent.click(copy);
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Edit note' })).toBeNull(); });
    expect((await getTestDB().getAllNotes()).map(row => row.body).sort()).toEqual(['Shopping desktop', 'Shopping phone']);
  });

  it('redoes with Ctrl+Shift+Z, which browsers report as a capital Z', async () => {
    const user = userEvent.setup();
    await getTestDB().createNote({ body: 'One' });
    await renderApp();
    await user.click(await screen.findByText('One'));
    await user.type(bodyInput(), ' two');
    fireEvent.keyDown(bodyInput(), { key: 'z', ctrlKey: true });
    expect(bodyInput()).not.toHaveValue('One two');
    fireEvent.keyDown(bodyInput(), { key: 'Z', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(bodyInput(), { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(bodyInput()).toHaveValue('One two');
  });

  it('offers a current default time and returns focus after leaving the reminder form', async () => {
    const user = userEvent.setup();
    await getTestDB().createNote({ body: 'Plan' });
    await renderApp();
    await user.click(await screen.findByText('Plan'));
    await user.click(screen.getByRole('button', { name: 'Add reminder' }));
    const suggested = screen.getByLabelText<HTMLInputElement>('Date and time').value;
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add reminder' })).toHaveFocus();
    const later = Date.now() + 5 * 3_600_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await user.click(screen.getByRole('button', { name: 'Add reminder' }));
    expect(screen.getByLabelText<HTMLInputElement>('Date and time').value > suggested).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Set reminder' }));
    await user.click(await screen.findByRole('button', { name: 'Remove reminder' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Add reminder' })).toHaveFocus(); });
  });
});

describe('ticking tasks on a card', () => {
  it('saves several tasks ticked before the first save returns', async () => {
    const note = await getTestDB().createNote({ body: '- [ ] One\n- [ ] Two\n- [x] Three' });
    const alert = vi.fn();
    vi.stubGlobal('alert', alert);
    const { apiFetch, release } = slowEdits();
    await renderApp('/inbox', apiFetch);
    await screen.findByText('One');
    for (const box of within(getNoteCardByText('One')).getAllByRole('checkbox')) fireEvent.click(box);
    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(async () => {
      expect((await getTestDB().getNote(note.id))?.body).toBe('- [x] One\n- [x] Two\n- [ ] Three');
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(alert).not.toHaveBeenCalled();
  });

  it('unticks the box again when the save fails', async () => {
    await getTestDB().createNote({ body: '- [ ] One' });
    const alert = vi.fn();
    vi.stubGlobal('alert', alert);
    await renderApp();
    const box = await screen.findByRole('checkbox');
    vi.spyOn(getTestDB(), 'updateNote').mockRejectedValueOnce(new Error('Disk full'));
    fireEvent.click(box);
    await waitFor(() => { expect(alert).toHaveBeenCalledOnce(); });
    expect(box).not.toBeChecked();
  });
});
