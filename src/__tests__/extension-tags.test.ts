import fc from 'fast-check';
import { expect, it } from 'vitest';
import { getTestDB } from './app-test-utils.tsx';
import { startExtension } from './extension-test-utils.ts';

it('saves a page, linked image, link or full selection with the chosen existing tag', async () => {
  const db = getTestDB();
  await db.createNote({ body: 'seed', initialTagNames: ['travel', 'cats', 'food'] });
  const ext = await startExtension();
  expect(ext.tags().map(item => item.title)).toEqual(['cats', 'food', 'travel']);
  const [cats, food, travel] = ext.tags();
  if (cats === undefined || food === undefined || travel === undefined) throw new Error('Missing tag choices');
  expect(cats.contexts).toEqual(['page', 'image', 'link', 'selection']);
  await ext.capture(travel, {});
  await ext.capture(cats, { mediaType: 'image', srcUrl: 'https://example.org/cat.jpg', linkUrl: 'https://example.org/album' });
  await ext.capture(food, { linkUrl: 'https://example.org/recipe' });
  await ext.capture(food, { selectionText: 'Full selection' });
  const plain = ext.menus.get('save-image');
  if (plain === undefined) throw new Error('Missing untagged capture');
  await ext.capture(plain, { srcUrl: 'https://example.org/plain.jpg' });
  expect((await db.getAllNotes()).map(n => [n.title, n.body, n.tags.map(tag => tag.name)])).toEqual([
    ['', 'https://example.org/plain.jpg', []],
    ['', 'Full\nselection', ['food']],
    ['', 'https://example.org/recipe', ['food']],
    ['', 'https://example.org/cat.jpg', ['cats']],
    ['A page', 'https://example.org/page', ['travel']],
    ['', 'seed', expect.any(Array)],
  ]);
});

it('refreshes new tags, resolves renames and never recreates a deleted tag from a stale menu', async () => {
  const db = getTestDB();
  const ext = await startExtension();
  expect(ext.menus.has('save-tagged')).toBe(false);
  const seed = await db.createNote({ body: 'seed', initialTagNames: ['food'] });
  await ext.refresh();
  const [food] = ext.tags();
  const [tag] = seed.tags;
  if (food === undefined || tag === undefined) throw new Error('Missing tag');
  await db.renameTag('food', 'recipes');
  await ext.capture(food, {});
  expect((await db.getAllNotes())[0]?.tags).toMatchObject([{ name: 'recipes' }]);
  await db.deleteTag(tag.id);
  await ext.capture(food, {});
  expect(await db.getAllTags()).toEqual([]);
  expect(await db.getAllNotes()).toHaveLength(2);
  await ext.refresh();
  expect(ext.menus.has('save-tagged')).toBe(false);
});

it('matches the server tags after any mix of edits, outages and worker restarts', async () => {
  const db = getTestDB();
  const ext = await startExtension();
  const name = fc.constantFrom('art', 'R&D', 'food & drink', 'later');
  const step = fc.oneof(
    fc.record({ type: fc.constant('add' as const), name }),
    fc.record({ type: fc.constant('remove' as const), name }),
    fc.constant({ type: 'offline' as const }),
    fc.constant({ type: 'restart' as const }),
  );
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 8 }), async steps => {
    for (const change of steps) {
      if (change.type === 'restart') ext.restart();
      else if (change.type === 'offline') {
        const before = [...ext.menus.keys()];
        ext.api.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await ext.refresh();
        expect([...ext.menus.keys()]).toEqual(before);
      } else if (change.type === 'add') {
        await db.createNote({ body: '', initialTagNames: [change.name] });
      } else {
        const tag = (await db.getAllTags()).find(item => item.name === change.name);
        if (tag !== undefined) await db.deleteTag(tag.id);
      }
    }
    // Overlapping refreshes must not interleave their rebuilds.
    await Promise.all([ext.refresh(), ext.refresh()]);
    // Chrome reads a single & in a menu title as an access key marker.
    expect(ext.tags().map(item => item.title.replaceAll('&&', '&')))
      .toEqual((await db.getAllTags()).map(tag => tag.name));
    expect(ext.tags().every(item => !item.title.replaceAll('&&', '').includes('&'))).toBe(true);
    expect(ext.menus.has('save-tagged')).toBe(ext.tags().length > 0);
  }), { numRuns: 30 });
});

it('does not let an earlier success clear the badge of a later failure', async () => {
  const ext = await startExtension();
  const link = { id: 'save-link' };
  await ext.capture(link, { linkUrl: 'https://example.org/saved' });
  expect(ext.badges.get(7)).toBe('✓');
  ext.api.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await ext.capture(link, { linkUrl: 'https://example.org/lost' });
  ext.elapse();
  expect(ext.badges.get(7)).toBe('!');
  expect(await ext.popup.storage.local.get('recentErrors')).toMatchObject({
    recentErrors: [{ message: 'Could not reach Keeper.' }],
  });
  await ext.capture(link, { linkUrl: 'https://example.org/again' });
  ext.elapse();
  expect(ext.badges.get(7)).toBe('');
});

it('records a failed capture even when its tab has gone', async () => {
  const ext = await startExtension();
  ext.closedTabs.add(7);
  const link = { id: 'save-link' };
  await ext.capture(link, { linkUrl: 'https://example.org/saved' });
  ext.elapse();
  ext.api.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await ext.capture(link, { linkUrl: 'https://example.org/lost' });
  expect(await getTestDB().getAllNotes()).toHaveLength(1);
  expect(await ext.popup.storage.local.get('recentErrors')).toMatchObject({
    recentErrors: [{ message: 'Server responded 500' }],
  });
});

it('never saves an image address that only works inside its page', async () => {
  const db = getTestDB();
  await db.createNote({ body: 'seed', initialTagNames: ['cats'] });
  const ext = await startExtension();
  const [cats] = ext.tags();
  if (cats === undefined) throw new Error('Missing tag');
  for (const srcUrl of ['blob:https://example.org/1', 'data:image/png;base64,AAAA']) {
    for (const menu of [{ id: 'save-image' }, { id: 'keep-image' }, cats]) {
      await ext.capture(menu, { mediaType: 'image', srcUrl });
      expect(ext.badges.get(7)).toBe('!');
    }
  }
  expect(await db.getAllNotes()).toHaveLength(1);
  // Search results often link an inline thumbnail to the real page.
  await ext.capture(cats, { mediaType: 'image', srcUrl: 'data:image/png;base64,AAAA', linkUrl: 'https://example.org/cat' });
  expect((await db.getAllNotes())[0]).toMatchObject({ body: 'https://example.org/cat', tags: [{ name: 'cats' }] });
});
