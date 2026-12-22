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
