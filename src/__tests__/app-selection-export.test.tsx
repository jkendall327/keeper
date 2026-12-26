import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getNoteCardByText, getTestDB, renderApp, TestEventSource } from './app-test-utils';

describe('App selection, export, and toolbar actions', () => {
it('selects the whole result set outside editors and leaves text fields and dialogs alone', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'Other' });
  for (let i = 0; i < 40; i++) await db.createNote({ body: `Match ${String(i)}` });
  await renderApp('/inbox?q=Match');
  await screen.findByText('40 results');
  expect(document.querySelectorAll('[data-note-id]').length).toBeLessThan(40);
  expect(screen.queryByRole('button', { name: 'Select All' })).toBeNull();

  const search = screen.getByRole('textbox', { name: 'Search notes' });
  const quickAdd = screen.getByPlaceholderText('Take a note...');
  for (const field of [quickAdd, search]) {
    field.focus();
    await user.keyboard('{Control>}a{/Control}');
    expect(screen.queryByText('40 selected')).toBeNull();
  }
  search.blur();
  await user.keyboard('{Control>}a{/Control}');
  await user.keyboard('{Control>}a{/Control}');
  expect(screen.getByText('40 selected')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(screen.queryByText('40 selected')).toBeNull();
  await user.keyboard('{Meta>}a{/Meta}');
  expect(screen.getByText('40 selected')).toBeVisible();
  await user.keyboard('{Escape}');

  const [match] = screen.getAllByText('Match', { selector: 'mark' });
  if (match === undefined) throw new Error('Expected a matching note');
  await user.click(match);
  const dialog = await screen.findByRole('dialog', { name: 'Edit note' });
  expect(fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Close note' }), { key: 'a', ctrlKey: true })).toBe(true);
  expect(screen.queryByText('40 selected')).toBeNull();
});

it('shuffles within sections, keeps navigation in sync and resets on a search change', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'Older' });
  await db.createNote({ body: 'Newer' });
  await db.createNote({ body: 'Pinned', pinned: true });
  await renderApp();
  const cards = () => Array.from(document.querySelectorAll('[data-note-id] p'), p => p.textContent);
  const shuffle = screen.getByRole('button', { name: 'Shuffle notes' });
  expect(cards()).toEqual(['Pinned', 'Newer', 'Older']);
  await user.click(shuffle);
  expect(cards()).toEqual(['Pinned', 'Older', 'Newer']);
  await user.click(screen.getByText('Pinned'));
  await user.click(await screen.findByRole('button', { name: 'Next note' }));
  await waitFor(() => expect(screen.getByPlaceholderText('Note')).toHaveValue('Older'));
  await user.keyboard('{Escape}');
  await user.type(screen.getByPlaceholderText('Take a note...'), 'Added{Enter}');
  await screen.findByText('Added');
  expect(cards()).toEqual(['Pinned', 'Added', 'Older', 'Newer']);
  await user.type(screen.getByRole('textbox', { name: 'Search notes' }), 'Older');
  await screen.findByText('1 result');
  expect(shuffle).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  await waitFor(() => { expect(cards()).toEqual(['Pinned', 'Added', 'Newer', 'Older']); });
});

it('reshuffles search results and restores the default order on leaving a view', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'Book A' });
  await db.createNote({ body: 'Book B' });
  await db.createNote({ body: 'Other' });
  await renderApp('/inbox?q=Book');
  await screen.findByText('2 results');
  const cards = () => Array.from(document.querySelectorAll('[data-note-id] p'), p => p.textContent);
  const original = cards();
  const shuffle = screen.getByRole('button', { name: 'Shuffle notes' });
  await user.click(shuffle);
  expect(cards()).toEqual([...original].reverse());
  await user.click(shuffle);
  expect(cards()).toEqual(original);
  await user.click(shuffle);
  await user.click(screen.getByText('Untagged'));
  await waitFor(() => { expect(window.location.pathname).toBe('/untagged'); });
  expect(cards()).toEqual(original);
});

it('clears bulk selection when the search query changes', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'Alpha selected note' });
  await db.createNote({ body: 'Beta selected note' });
  await renderApp();

  await user.keyboard('{Control>}');
  await user.click(await screen.findByText((_, element) => element?.tagName === 'P' && element.textContent === 'Alpha selected note'));
  await user.click(screen.getByText('Beta selected note'));
  await user.keyboard('{/Control}');
  expect(screen.getByText('2 selected')).toBeInTheDocument();

  await user.type(screen.getByPlaceholderText(/Search notes/), 'Alpha');

  expect(await screen.findByText((_, element) => element?.tagName === 'P' && element.textContent === 'Alpha selected note')).toBeInTheDocument();
  expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
  expect(screen.queryByText('Export')).not.toBeInTheDocument();
});

it('ctrl-drag rectangle selection adds to the existing selected notes', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');
  for (const text of ['Note A', 'Note B', 'Note C']) {
    await user.type(input, text);
    await user.keyboard('{Enter}');
    await screen.findByText(text);
  }

  await user.keyboard('{Control>}');
  await user.click(screen.getByText('Note A'));
  await user.keyboard('{/Control}');
  expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'true');

  // Newest first: C at 0-150, B at 166-316, A at 332-482.
  const grid = placeNoteGrid('Note A');
  fireEvent.mouseDown(grid, { button: 0, clientX: 0, clientY: 70, ctrlKey: true });
  fireEvent.mouseMove(document, { clientX: 120, clientY: 210, ctrlKey: true });
  fireEvent.mouseUp(document);

  await waitFor(() => {
    expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'true');
    expect(getNoteCardByText('Note B')).toHaveAttribute('aria-pressed', 'true');
    expect(getNoteCardByText('Note C')).toHaveAttribute('aria-pressed', 'true');
  });
});

it('starts rectangle selection from the quick-add band above the note grid', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');
  for (const text of ['Note A', 'Note B']) {
    await user.type(input, text);
    await user.keyboard('{Enter}');
    await screen.findByText(text);
  }

  // The grid starts below the quick-add band: B at 120-270, A at 286-436.
  const grid = placeNoteGrid('Note A', 120);
  fireEvent.mouseDown(grid, { button: 0, clientX: 250, clientY: 70 });
  fireEvent.mouseMove(document, { clientX: 0, clientY: 300 });
  fireEvent.mouseUp(document);

  await waitFor(() => {
    expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'true');
    expect(getNoteCardByText('Note B')).toHaveAttribute('aria-pressed', 'true');
  });
});

it('ctrl-click toggles note selection without opening modal', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');
  for (const text of ['Note A', 'Note B', 'Note C']) {
    await user.type(input, text);
    await user.keyboard('{Enter}');
    await screen.findByText(text);
  }

  // Ctrl-click Note A (hold Ctrl, click, release)
  const noteA = await screen.findByText('Note A');
  await user.keyboard('{Control>}');
  await user.click(noteA);
  await user.keyboard('{/Control}');

  // Note A should be selected
  const cardA = getNoteCardByText('Note A');
  expect(cardA).toHaveAttribute('aria-pressed', 'true');

  // Modal should NOT open
  expect(screen.queryByPlaceholderText('Title')).not.toBeInTheDocument();

  // Ctrl-click Note B
  const noteB = await screen.findByText('Note B');
  await user.keyboard('{Control>}');
  await user.click(noteB);
  await user.keyboard('{/Control}');

  // Both A and B should be selected
  const cardB = getNoteCardByText('Note B');
  expect(cardA).toHaveAttribute('aria-pressed', 'true');
  expect(cardB).toHaveAttribute('aria-pressed', 'true');

  // Ctrl-click A again to deselect
  await user.keyboard('{Control>}');
  await user.click(screen.getByText('Note A'));
  await user.keyboard('{/Control}');

  // A deselected, B still selected
  await waitFor(() => {
    expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'false');
    expect(getNoteCardByText('Note B')).toHaveAttribute('aria-pressed', 'true');
  });
});

it('shift-click selects a range of notes', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');
  for (const text of ['Note A', 'Note B', 'Note C', 'Note D', 'Note E']) {
    await user.type(input, text);
    await user.keyboard('{Enter}');
    await screen.findByText(text);
  }

  // Ctrl-click Note A to select it (and set lastClicked)
  const noteA = await screen.findByText('Note A');
  await user.keyboard('{Control>}');
  await user.click(noteA);
  await user.keyboard('{/Control}');

  // Shift-click Note C to select range A-C
  const noteC = await screen.findByText('Note C');
  await user.keyboard('{Shift>}');
  await user.click(noteC);
  await user.keyboard('{/Shift}');

  // Exactly notes A, B, C should be selected — verified via count + identity
  await waitFor(() => {
    // Count via semantic query and verify each check is inside a selected card
    const checks = screen.getAllByLabelText('Selected');
    expect(checks).toHaveLength(3);
    const check0 = checks[0];
    const check1 = checks[1];
    const check2 = checks[2];
    if (check0 === undefined || check1 === undefined || check2 === undefined) throw new Error('Missing checks');
    const checkCard0 = check0.closest('[data-note-id][role="button"]');
    const checkCard1 = check1.closest('[data-note-id][role="button"]');
    const checkCard2 = check2.closest('[data-note-id][role="button"]');
    if (checkCard0 === null) throw new Error('Check 0 not inside a note card');
    if (checkCard1 === null) throw new Error('Check 1 not inside a note card');
    if (checkCard2 === null) throw new Error('Check 2 not inside a note card');
    expect(checkCard0).toHaveAttribute('aria-pressed', 'true');
    expect(checkCard1).toHaveAttribute('aria-pressed', 'true');
    expect(checkCard2).toHaveAttribute('aria-pressed', 'true');
    // Verify the specific cards are the right ones
    expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'true');
    expect(getNoteCardByText('Note B')).toHaveAttribute('aria-pressed', 'true');
    expect(getNoteCardByText('Note C')).toHaveAttribute('aria-pressed', 'true');
  });

  // D and E should not be selected
  expect(getNoteCardByText('Note D')).toHaveAttribute('aria-pressed', 'false');
  expect(getNoteCardByText('Note E')).toHaveAttribute('aria-pressed', 'false');
});

it('plain click in selection mode toggles selection instead of opening modal', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');
  for (const text of ['Note A', 'Note B']) {
    await user.type(input, text);
    await user.keyboard('{Enter}');
    await screen.findByText(text);
  }

  // Ctrl-click to select Note A
  const noteA = await screen.findByText('Note A');
  await user.keyboard('{Control>}');
  await user.click(noteA);
  await user.keyboard('{/Control}');

  const cardA = getNoteCardByText('Note A');
  expect(cardA).toHaveAttribute('aria-pressed', 'true');

  // Plain click on Note B — should add it to selection (not open modal)
  const noteB = await screen.findByText('Note B');
  await user.click(noteB);

  // Modal should NOT open
  expect(screen.queryByPlaceholderText('Title')).not.toBeInTheDocument();

  // Both notes should now be selected
  expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'true');
  expect(getNoteCardByText('Note B')).toHaveAttribute('aria-pressed', 'true');

  // Plain click on Note A again — should deselect it
  await user.click(screen.getByText('Note A'));
  expect(getNoteCardByText('Note A')).toHaveAttribute('aria-pressed', 'false');
  expect(getNoteCardByText('Note B')).toHaveAttribute('aria-pressed', 'true');

  // Deselect Note B — should exit selection mode
  await user.click(screen.getByText('Note B'));
  await waitFor(() => {
    expect(screen.queryByLabelText('Selected')).not.toBeInTheDocument();
  });
});

it.each(['add', 'remove'])('keeps notes selected after bulk label %s and closes the menu', async (operation) => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'Note to label', initialTagNames: operation === 'remove' ? ['foo'] : [] });
  await db.createNote({ body: 'Other labelled note', initialTagNames: ['foo'] });
  await renderApp();
  await screen.findByText('Note to label');

  const selectWithRectangle = () => {
    // Newest first: the other note at 0-150, the note to label at 166-316.
    const grid = placeNoteGrid('Note to label');
    fireEvent.pointerDown(grid, { button: 0, clientX: 0, clientY: 160 });
    fireEvent.mouseDown(grid, { button: 0, clientX: 0, clientY: 160 });
    fireEvent.mouseMove(document, { clientX: 120, clientY: 200 });
    fireEvent.mouseUp(document);
  };

  selectWithRectangle();
  await user.click(screen.getByRole('button', { name: 'Label' }));
  const checkbox = await screen.findByRole('checkbox', { name: 'foo' });
  expect(checkbox).toHaveProperty('checked', operation === 'remove');
  await user.click(checkbox);
  await waitFor(() => { expect(screen.queryByPlaceholderText('Enter label name')).not.toBeInTheDocument(); });
  expect(getNoteCardByText('Note to label')).toHaveAttribute('aria-pressed', 'true');

  await user.keyboard('{Escape}');
  expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  selectWithRectangle();
  expect(screen.getByText('1 selected')).toBeInTheDocument();
  expect(screen.queryByPlaceholderText('Enter label name')).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Label' }));
  expect(await screen.findByRole('checkbox', { name: 'foo' })).toHaveProperty('checked', operation === 'add');
});

it('archives the same selection immediately after creating a bulk label', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'First' });
  await db.createNote({ body: 'Second' });
  await db.createNote({ body: 'Leave alone' });
  await renderApp();

  await user.keyboard('{Control>}');
  await user.click(await screen.findByText('First'));
  await user.click(screen.getByText('Second'));
  await user.keyboard('{/Control}');
  await user.click(screen.getByTitle('Label'));
  await user.type(screen.getByPlaceholderText('Enter label name'), 'work{Enter}');
  await waitFor(() => { expect(screen.queryByPlaceholderText('Enter label name')).not.toBeInTheDocument(); });
  expect(screen.getByText('2 selected')).toBeVisible();

  await user.click(screen.getByTitle('Archive'));
  await screen.findByText('2 notes archived');
  expect(screen.getByText('Leave alone')).toBeVisible();
  expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
  expect(await db.getArchivedNotes()).toMatchObject([
    { body: 'Second', tags: [{ name: 'work' }] },
    { body: 'First', tags: [{ name: 'work' }] },
  ]);
});

it('clears selected notes that leave the active filtered view', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createNote({ body: 'Selected foo note', initialTagNames: ['foo'] });
  await renderApp('/tag/foo');

  await screen.findByText('Selected foo note');
  await user.keyboard('{Control>}');
  await user.click(screen.getByText('Selected foo note'));
  await user.keyboard('{/Control}');

  expect(screen.getByText('1 selected')).toBeInTheDocument();

  await user.click(screen.getByText('Label'));
  const fooCheckbox = await screen.findByRole('checkbox', { name: 'foo' });
  expect(fooCheckbox).toBeChecked();
  await user.click(fooCheckbox);

  await waitFor(() => {
    expect(screen.queryByText('Selected foo note')).not.toBeInTheDocument();
  });
  expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  expect(screen.queryByText('Export')).not.toBeInTheDocument();
});

it('burn button appears only after export and moves notes to trash on click', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');

  // Create two notes
  await user.type(input, 'Burn note 1');
  await user.keyboard('{Enter}');
  await screen.findByText('Burn note 1');

  await user.type(input, 'Burn note 2');
  await user.keyboard('{Enter}');
  await screen.findByText('Burn note 2');

  // Ctrl-click both to select
  await user.keyboard('{Control>}');
  await user.click(screen.getByText('Burn note 1'));
  await user.click(screen.getByText('Burn note 2'));
  await user.keyboard('{/Control}');

  // Open export modal
  await waitFor(() => {
    expect(screen.getByText('Export')).toBeInTheDocument();
  });
  await user.click(screen.getByText('Export'));

  // Export modal should open
  await screen.findByText('Copy to clipboard');

  // Burn button should NOT be visible before export
  expect(screen.queryByText(/Move .* to trash/)).not.toBeInTheDocument();

  // Click download (triggers export completion)
  await user.click(screen.getByText('Download .txt'));

  // Burn button should now appear
  const burnBtn = await screen.findByText('Move these 2 notes to trash');
  expect(burnBtn).toBeInTheDocument();

  // Click burn — notes should leave the active inbox view
  const originalConfirm = window.confirm;
  window.confirm = vi.fn(() => true);
  await user.click(burnBtn);

  // Notes should be moved out of the inbox
  await waitFor(() => {
    expect(screen.queryByText('Burn note 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Burn note 2')).not.toBeInTheDocument();
  });

  window.confirm = originalConfirm;
});

it('drops background-archived notes from selection and only burns the exported notes', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  const hidden = await db.createNote({ body: 'Archived elsewhere' });
  const visible = await db.createNote({ body: 'Still in the inbox' });
  await renderApp();
  screen.getByPlaceholderText('Take a note...').blur();
  await user.keyboard('{Control>}a{/Control}');
  expect(screen.getByText('2 selected')).toBeInTheDocument();

  await db.archiveNotes([hidden.id]);
  act(() => { TestEventSource.instances.forEach((source) => { source.emit('refresh'); }); });
  await waitFor(() => { expect(screen.queryByText('Archived elsewhere')).not.toBeInTheDocument(); });
  expect(screen.getByText('1 selected')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Export' }));
  expect(screen.getByLabelText('Export preview')).toHaveValue('Still in the inbox');
  await user.click(screen.getByRole('button', { name: 'Download .txt' }));
  await user.click(screen.getByRole('button', { name: 'Move this note to trash' }));
  await waitFor(async () => {
    expect((await db.getNote(visible.id))?.trashed).toBe(true);
  });
  expect((await db.getNote(hidden.id))?.trashed).toBe(false);
});

it('requires exporting again when a selected note changes after export', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  const note = await db.createNote({ body: 'Exported content' });
  await renderApp();
  screen.getByPlaceholderText('Take a note...').blur();
  await user.keyboard('{Control>}a{/Control}');
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await user.click(screen.getByRole('button', { name: 'Download .txt' }));
  expect(screen.getByRole('button', { name: 'Move this note to trash' })).toBeInTheDocument();

  await db.updateNote({ id: note.id, body: 'New content added elsewhere' });
  act(() => { TestEventSource.instances.forEach((source) => { source.emit('refresh'); }); });
  await waitFor(() => { expect(screen.getByLabelText('Export preview')).toHaveValue('New content added elsewhere'); });
  expect(screen.queryByRole('button', { name: 'Move this note to trash' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Download .txt' }));
  expect(screen.getByRole('button', { name: 'Move this note to trash' })).toBeInTheDocument();
});

it.each([
  ['Read https://example.com later', false],
  ['https://example.com\nhttps://example.org', true],
])('after exporting only the links of "%s", offers deletion: %s', async (body, offered) => {
  const user = userEvent.setup();
  await getTestDB().createNote({ body });
  await renderApp();
  screen.getByPlaceholderText('Take a note...').blur();
  await user.keyboard('{Control>}a{/Control}');
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await user.click(screen.getByRole('button', { name: 'URLs' }));
  await user.click(screen.getByRole('button', { name: 'Copy to clipboard' }));
  expect(await screen.findByText('Copied!')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Move this note to trash' }) !== null).toBe(offered);
  await user.click(screen.getByRole('button', { name: 'Text' }));
  await user.click(screen.getByRole('button', { name: 'Download .txt' }));
  expect(screen.getByRole('button', { name: 'Move this note to trash' })).toBeVisible();
});

it('runs autotag rules from the toolbar and archives matching notes', async () => {
  const user = userEvent.setup();
  await getTestDB().createAutoTagRule({ pattern: 'example\\.com', tagNames: ['web'] });
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');
  await user.type(input, 'Read https://example.com later');
  await user.keyboard('{Enter}');
  await screen.findByText('https://example.com');
  await user.type(input, 'Keep this visible');
  await user.keyboard('{Enter}');
  await screen.findByText('Keep this visible');

  const linkCard = getNoteCardByText('https://example.com');
  await user.keyboard('{Control>}');
  await user.click(linkCard);
  await user.keyboard('{/Control}');
  expect(screen.getByText('1 selected')).toBeInTheDocument();

  await user.click(screen.getByLabelText('Clean up notes'));

  await waitFor(() => {
    expect(screen.queryByText('https://example.com')).not.toBeInTheDocument();
  });
  expect(screen.getByText('Keep this visible')).toBeInTheDocument();
  expect(screen.getByText('1 matched, 1 archived')).toBeInTheDocument();
  expect(screen.queryByText('1 selected')).not.toBeInTheDocument();

  await user.click(screen.getByText('Archive'));
  await screen.findByText('https://example.com');
  const webLabels = screen.getAllByText('web');
  expect(webLabels[0]).toBeInTheDocument();
});

it('does not archive autotag matches when archive-tagged cleanup is disabled', async () => {
  const user = userEvent.setup();
  const db = getTestDB();
  await db.createAutoTagRule({ pattern: 'example\\.com', tagNames: ['web'] });
  await db.updateAppSettings({
    cleanupAutoTagRulesEnabled: true,
    cleanupArchiveTaggedEnabled: false,
  });
  const note = await db.createNote({ body: 'Keep https://example.com visible' });
  await renderApp();

  await screen.findByText('https://example.com');
  await user.click(screen.getByLabelText('Clean up notes'));

  expect(await screen.findByText('https://example.com')).toBeInTheDocument();
  expect(screen.getByText('1 matched, 0 archived')).toBeInTheDocument();
  await expect(db.getNote(note.id)).resolves.toMatchObject({
    archived: false,
    tags: [{ name: 'web' }],
  });
});

it('export separator toggle switches between compact and spaced output', async () => {
  const user = userEvent.setup();
  await renderApp();

  const input = await screen.findByPlaceholderText('Take a note...');

  // Create two notes
  await user.type(input, 'Note alpha');
  await user.keyboard('{Enter}');
  await screen.findByText('Note alpha');

  await user.type(input, 'Note beta');
  await user.keyboard('{Enter}');
  await screen.findByText('Note beta');

  // Ctrl-click both to select
  await user.keyboard('{Control>}');
  await user.click(screen.getByText('Note alpha'));
  await user.click(screen.getByText('Note beta'));
  await user.keyboard('{/Control}');

  // Open export modal
  await waitFor(() => {
    expect(screen.getByText('Export')).toBeInTheDocument();
  });
  await user.click(screen.getByText('Export'));

  // The export preview textarea should be visible
  const preview = screen.getByLabelText<HTMLTextAreaElement>('Export preview');

  // Default is Compact (single newline separator)
  const compactValue = preview.value;
  expect(compactValue).toContain('Note alpha');
  expect(compactValue).toContain('Note beta');
  // Single newline between them, not double
  expect(compactValue).not.toContain('\n\n');

  // Switch to Spaced
  const spacedRadio = screen.getByLabelText('Spaced');
  await user.click(spacedRadio);

  // Now the preview should have double newlines
  const spacedValue = preview.value;
  expect(spacedValue).toContain('\n\n');
});
});

// Rectangle selection hit-tests the computed card layout. The test DOM has no
// layout, so cards use the 150px estimate with 16px gaps in a single lane.
function placeNoteGrid(noteText: string, top = 0) {
  const grid = getNoteCardByText(noteText).parentElement?.parentElement;
  if (grid === null || grid === undefined) throw new Error('Note grid not found');
  setElementRect(grid, { left: 0, top, right: 500, bottom: top + 500 });
  return grid;
}

function setElementRect(element: Element, rect: { left: number; top: number; right: number; bottom: number }) {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  element.getBoundingClientRect = () => ({
    ...rect,
    width,
    height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  });
}

it.each([6, 13, 26])('refreshes the inbox once when cleanup archives %i notes, then skips a no-op refresh', async (size) => {
  const db = getTestDB();
  await db.createAutoTagRule({ pattern: 'cleanup\\.example', tagNames: ['web'] });
  for (let i = 0; i < size; i++) {
    await db.createNote({ body: `https://cleanup.example/${String(i)}` });
    await db.createNote({ body: `Keep ${String(i)}` });
  }
  await renderApp();
  const reads = vi.spyOn(db, 'getAllNotes');
  const button = await screen.findByLabelText('Clean up notes');
  fireEvent.click(button);
  await screen.findByText(`${String(size)} matched, ${String(size)} archived`);
  expect(reads).toHaveBeenCalledTimes(1);
  reads.mockClear();
  fireEvent.click(button);
  await screen.findByText('0 matched, 0 archived');
  expect(reads).not.toHaveBeenCalled();
});
