import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { vi } from 'vitest';
import { getTestApiFetch, getTestDB } from './app-test-utils.tsx';

const background = readFileSync('extension/background.js', 'utf8');

export interface MenuItem {
  id: string;
  title: string;
  contexts: string[];
  parentId?: string;
}

type Values = Record<string, unknown>;
type StorageListener = (changes: Record<string, { newValue: unknown }>, area: string) => unknown;

interface Listeners {
  installed?: () => Promise<unknown>;
  alarm?: (alarm: { name: string }) => Promise<unknown>;
  message?: (msg: object, sender: object, respond: (value: unknown) => void) => void;
  clicked?: (info: object, tab: object) => Promise<void>;
  changed?: StorageListener;
}

const page = { id: 7, title: 'A page', url: 'https://example.org/page' };

// Run the service worker against the same Fastify routes and SQLite as the app.
// Storage, menus and badges belong to the browser, so they survive restart().
export async function startExtension() {
  await getTestDB().updateAppSettings({ linkPreviewFetchEnabled: false });
  const api = vi.fn(getTestApiFetch());
  const menus = new Map<string, MenuItem>();
  const badges = new Map<number, string>();
  const closedTabs = new Set<number>();
  const alarms = new Set<string>();
  let timers = new Map<number, () => void>();
  let nextTimer = 0;
  let listeners: Listeners = {};

  function area(name: string, values: Values = {}) {
    return {
      get(query?: string | Values) {
        const result: Values = typeof query === 'object' ? { ...query } : {};
        const keys = typeof query === 'string' ? [query] : Object.keys(query ?? values);
        for (const key of keys) if (key in values) result[key] = values[key];
        return Promise.resolve(structuredClone(result));
      },
      set(changes: Values) {
        Object.assign(values, structuredClone(changes));
        listeners.changed?.(Object.fromEntries(
          Object.entries(changes).map(([key, newValue]) => [key, { newValue }])), name);
        return Promise.resolve();
      },
      remove(key: string) { Reflect.deleteProperty(values, key); return Promise.resolve(); },
    };
  }
  const storage = {
    sync: area('sync'),
    session: area('session'),
    local: area('local'),
    onChanged: { addListener(callback: StorageListener) { listeners.changed = callback; } },
  };
  const badge = (tabId: number, text?: string) => {
    if (closedTabs.has(tabId)) return Promise.reject(new Error(`No tab with id: ${String(tabId)}.`));
    if (text !== undefined) badges.set(tabId, text);
    return Promise.resolve();
  };
  const listen = <Name extends keyof Listeners>(name: Name) => ({
    addListener(callback: NonNullable<Listeners[Name]>) { listeners[name] = callback; },
  });
  const chrome = {
    alarms: { create: (name: string) => { alarms.add(name); }, onAlarm: listen('alarm') },
    runtime: {
      onInstalled: listen('installed'),
      onStartup: { addListener: vi.fn() },
      onMessage: listen('message'),
    },
    action: {
      setBadgeText: ({ tabId, text }: { tabId: number; text: string }) => badge(tabId, text),
      setBadgeBackgroundColor: ({ tabId }: { tabId: number }) => badge(tabId),
    },
    storage,
    scripting: { executeScript: () => Promise.resolve([{ result: 'Full\nselection' }]) },
    contextMenus: {
      create(menu: MenuItem) {
        if (menus.has(menu.id)) throw new Error('Duplicate menu ' + menu.id);
        menus.set(menu.id, menu);
      },
      removeAll: () => { menus.clear(); return Promise.resolve(); },
      onClicked: listen('clicked'),
    },
  };

  // Chrome stops an idle worker, which drops its variables and timers.
  function restart() {
    listeners = {};
    timers = new Map();
    runInNewContext(background, {
      chrome, URL, AbortSignal,
      setTimeout(callback: () => void) { timers.set(++nextTimer, callback); return nextTimer; },
      clearTimeout(id: number) { timers.delete(id); },
      console: { error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
      fetch: (url: string, init: RequestInit) => api(new URL(url).pathname, init),
    });
  }
  function listener<Name extends keyof Listeners>(name: Name) {
    const callback = listeners[name];
    if (callback === undefined) throw new Error('Missing listener ' + name);
    return callback;
  }

  restart();
  await listener('installed')();
  const [alarm] = alarms;
  if (alarm === undefined) throw new Error('Missing refresh alarm');

  return {
    api,
    badges,
    closedTabs,
    menus,
    restart,
    popup: {
      extension: {},
      runtime: { sendMessage: (msg: object) => new Promise(resolve => { listener('message')(msg, {}, resolve); }) },
      storage,
    },
    elapse() {
      const due = [...timers.values()];
      timers.clear();
      for (const callback of due) callback();
    },
    tags: () => Array.from(menus.values()).filter(item => item.parentId === 'save-tagged'),
    refresh: () => listener('alarm')({ name: alarm }),
    capture: (menu: Pick<MenuItem, 'id' | 'parentId'>, context: object) => listener('clicked')(
      { menuItemId: menu.id, parentMenuItemId: menu.parentId, ...context }, page,
    ),
  };
}
