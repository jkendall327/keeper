import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { vi } from 'vitest';
import { getTestApiFetch, getTestDB } from './app-test-utils.tsx';

const background = readFileSync('extension/background.js', 'utf8');

interface MenuItem {
  id: string;
  title: string;
  contexts: string[];
  parentId?: string;
}

// Run the service worker against the same Fastify routes and SQLite as the app.
export async function startExtension() {
  await getTestDB().updateAppSettings({ linkPreviewFetchEnabled: false });
  const api = vi.fn(getTestApiFetch());
  const session: Record<string, unknown> = {};
  const onMessage = vi.fn<(callback: (msg: object, sender: object, respond: (value: unknown) => void) => void) => void>();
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
      onMessage: { addListener: onMessage },
    },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    storage: {
      sync: { get: () => Promise.resolve({ serverUrl: 'http://localhost:3001' }) },
      session: {
        get: () => Promise.resolve(structuredClone(session)),
        set(values: object) { Object.assign(session, structuredClone(values)); return Promise.resolve(); },
        remove(key: string) { Reflect.deleteProperty(session, key); return Promise.resolve(); },
      },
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

  const listener = onMessage.mock.calls[0]?.[0];
  if (listener === undefined) throw new Error('Missing message listener');
  const sendMessage = (msg: object) => new Promise(resolve => { listener(msg, {}, resolve); });
  return {
    api,
    popup: { extension: {}, runtime: { sendMessage }, storage: chrome.storage },
    menus,
    tags: () => Array.from(menus.values()).filter(item => item.parentId === 'save-tagged'),
    refresh: () => refresh({ name: alarmName }),
    capture: (menu: MenuItem, context: object) => click(
      { menuItemId: menu.id, parentMenuItemId: menu.parentId, ...context },
      { id: 7, title: 'A page', url: 'https://example.org/page' },
    ),
  };
}
