import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { getTestApiFetch, getTestDB } from './app-test-utils.tsx';

const background = readFileSync('extension/background.js', 'utf8');

interface MenuItem {
  id: string;
  title: string;
  contexts: string[];
  parentId?: string;
}

// Run the service worker against the same Fastify routes and SQLite as the app.
async function startExtension() {
  await getTestDB().updateAppSettings({ linkPreviewFetchEnabled: false });
  const api = getTestApiFetch();
  const menus = new Map<string, MenuItem>();
  const storage: Record<string, unknown> = {};
  const onInstalled = vi.fn<(callback: () => Promise<void>) => void>();
  const onAlarm = vi.fn<(callback: (alarm: { name: string }) => Promise<void>) => void>();
  const onClicked = vi.fn<(callback: (info: object, tab: object) => Promise<void>) => void>();
  const alarm = vi.fn<(name: string) => void>();
  const chrome = {
    alarms: { create: alarm, onAlarm: { addListener: onAlarm } },
    runtime: {
      onInstalled: { addListener: onInstalled },
      onStartup: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
    },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    storage: {
      sync: { get: () => Promise.resolve({ serverUrl: 'http://localhost:3001' }) },
      local: {
        get: () => Promise.resolve(storage),
        set: (values: object) => { Object.assign(storage, values); },
      },
      onChanged: { addListener: vi.fn() },
    },
    scripting: { executeScript: () => Promise.resolve([{ result: 'Full\nselection' }]) },
    contextMenus: {
      create: (menu: MenuItem) => menus.set(menu.id, menu),
      removeAll: () => { menus.clear(); return Promise.resolve(); },
      onClicked: { addListener: onClicked },
    },
  };
  runInNewContext(background, {
    chrome, URL, AbortSignal, setTimeout: vi.fn(), console: { error: vi.fn(), debug: vi.fn() },
    fetch: (url: string, init: RequestInit) => api(new URL(url).pathname, init),
  });
  const install = onInstalled.mock.calls[0]?.[0];
  const click = onClicked.mock.calls[0]?.[0];
  const refresh = onAlarm.mock.calls[0]?.[0];
  if (install === undefined || click === undefined || refresh === undefined) throw new Error('Missing listener');
  await install();
  const alarmName = alarm.mock.calls[0]?.[0];
  if (alarmName === undefined) throw new Error('Missing refresh alarm');

  return {
    menus,
    tags: () => Array.from(menus.values()).filter(item => item.parentId === 'save-tagged'),
    refresh: () => refresh({ name: alarmName }),
    capture: (menu: MenuItem, context: object) => click(
      { menuItemId: menu.id, parentMenuItemId: menu.parentId, ...context },
      { id: 7, title: 'A page', url: 'https://example.org/page' },
    ),
  };
}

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
