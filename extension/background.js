const DEFAULT_SERVER_URL = "http://localhost:3001";
const INVALID_SERVER_URL_ERROR = "Server URL must be http://localhost:<port>.";
const MAX_ERRORS = 3;

async function storeError(message) {
  try {
    const { recentErrors = [] } = await chrome.storage.local.get("recentErrors");
    recentErrors.unshift({ message, time: Date.now() });
    if (recentErrors.length > MAX_ERRORS) recentErrors.length = MAX_ERRORS;
    await chrome.storage.local.set({ recentErrors });
  } catch (error) {
    // The history is a convenience. The popup still needs its reply.
    console.warn("Keeper: could not record an error", error);
  }
}

function isUnreachable(error) {
  return error.name === "TypeError" || error.name === "TimeoutError";
}

function errorMessage(error) {
  return isUnreachable(error) ? "Could not reach Keeper." : error.message;
}

async function getServerUrl() {
  const result = await chrome.storage.sync.get({ serverUrl: DEFAULT_SERVER_URL });
  const url = normalizeKeeperServerUrl(result.serverUrl);
  if (url === null) throw new Error(INVALID_SERVER_URL_ERROR);
  return url;
}

function normalizeKeeperServerUrl(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "http:" || url.hostname !== "localhost" || url.port === "") {
    return null;
  }

  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/, "");
}

const extensionHeaders = { "Content-Type": "application/json", "X-Keeper-Source": "extension" };

async function saveNote(serverUrl, { title, body, pinned, inSight, todo, tagIds = [] }) {
  const payload = { body: body.trimEnd() };
  // Resolve all choices in one request. IDs are scoped to the configured server.
  if (tagIds.length) {
    const tags = await fetchTags(serverUrl);
    const names = new Map(tags.map(tag => [tagId(serverUrl, tag.id), tag.name]));
    payload.initialTagNames = tagIds.map(id => {
      if (!names.has(id)) throw new Error("A tag is no longer available. Remove it and try again.");
      return names.get(id);
    });
  }
  if (todo) (payload.initialTagNames ??= []).push("TODO");
  if (title) payload.title = title;
  if (pinned) payload.pinned = true;
  if (inSight) payload.inSight = true;
  const response = await fetch(serverUrl + "/api/notes", {
    method: "POST",
    headers: extensionHeaders,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 409 && inSight) {
    throw new Error("In sight is full. Turn it off or free a slot on the new tab page.");
  }
  if (!response.ok) throw new Error("Server responded " + response.status);
  return response.json();
}

async function saveTabs(serverUrl, tabs) {
  const ids = [];
  const failed = [];
  for (const [index, tab] of tabs.entries()) {
    try {
      const note = await saveNote(serverUrl, { title: tab.title, body: tab.url });
      ids.push(note.id);
    } catch (error) {
      if (isUnreachable(error)) {
        // Don't keep trying every remaining tab if the server is unreachable.
        failed.push(...tabs.slice(index));
        break;
      }
      failed.push(tab);
    }
  }
  if (failed.length) await storeError(`Saved ${ids.length} tabs, failed ${failed.length}`);
  return { ids, failed };
}

function getSelectionScriptTarget(info, tab) {
  if (typeof tab?.id !== "number") return null;

  const target = { tabId: tab.id };
  if (typeof info.frameId === "number") {
    target.frameIds = [info.frameId];
  }
  return target;
}

function getSelectedText() {
  const activeElement = document.activeElement;
  if (
    activeElement instanceof HTMLTextAreaElement ||
    activeElement instanceof HTMLInputElement
  ) {
    const start = activeElement.selectionStart ?? 0;
    const end = activeElement.selectionEnd ?? start;
    return activeElement.value.slice(start, end);
  }

  return window.getSelection()?.toString() ?? "";
}

async function getPageSelectionText(info, tab) {
  const target = getSelectionScriptTarget(info, tab);
  if (target === null) return "";

  try {
    const results = await chrome.scripting.executeScript({
      target,
      func: getSelectedText,
    });
    const result = results[0]?.result;
    return typeof result === "string" ? result : "";
  } catch (err) {
    console.debug("Keeper: could not read page selection, using context menu text", err);
    return "";
  }
}

// Inline and blob addresses mean nothing outside the page that made them.
function isInlineImage(url) {
  return /^(blob|data):/i.test(url);
}

function imageBody(url) {
  if (isInlineImage(url)) throw new Error("This image needs to be pasted into Keeper.");
  return url;
}

async function buildNote(info, tab) {
  if (info.menuItemId === "save-page") {
    return { title: tab?.title || undefined, body: tab?.url || "" };
  }
  if (info.menuItemId === "keep-image") {
    // Image CDN URLs often have no file extension. Preserve the image markup.
    const source = new URL(info.srcUrl);
    if (!["https:", "http:"].includes(source.protocol)) {
      throw new Error("This image needs to be pasted into Keeper.");
    }
    const url = source.href.replaceAll("(", "%28").replaceAll(")", "%29");
    return { body: `![Image](${url})`, inSight: true };
  }
  if (info.menuItemId === "save-image") {
    return { body: imageBody(info.srcUrl || "") };
  }
  if (info.menuItemId === "save-link") {
    return { body: info.linkUrl || "" };
  }
  if (info.menuItemId === "save-selection" || info.selectionText) {
    const pageSelection = await getPageSelectionText(info, tab);
    return { body: pageSelection || info.selectionText || "" };
  }
  // A linked image exposes both URLs. Prefer the image for tagged captures,
  // unless it is an inline thumbnail.
  const image = !info.mediaType || info.mediaType === "image" ? info.srcUrl : "";
  if (image && !(info.linkUrl && isInlineImage(image))) return { body: imageBody(image) };
  if (info.linkUrl) return { body: info.linkUrl };
  // Page save
  return { title: tab?.title || undefined, body: tab?.url || "" };
}

const TAG_REFRESH = "keeper-refresh-tags";
const TAG_CONTEXTS = ["page", "image", "link", "selection"];

function tagId(serverUrl, id) {
  return `tag:${serverUrl}:${id}`;
}

async function fetchTags(serverUrl) {
  const response = await fetch(`${serverUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Server responded ${response.status}`);
  const tags = await response.json();
  return tags.map(({ id, name }) => ({ id, name }));
}

async function rebuildMenus(serverUrl, tags) {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: "save-page",
    title: "Save page to Keeper",
    contexts: ["page", "image"],
  });
  chrome.contextMenus.create({
    id: "save-link",
    title: "Save link to Keeper",
    contexts: ["link"],
  });
  chrome.contextMenus.create({
    id: "save-selection",
    title: "Save selection to Keeper",
    contexts: ["selection"],
  });
  chrome.contextMenus.create({
    id: "save-image",
    title: "Save image to Keeper",
    contexts: ["image"],
  });
  chrome.contextMenus.create({
    id: "keep-image",
    title: "Keep image in sight",
    contexts: ["image"],
  });
  if (tags.length === 0) return;
  chrome.contextMenus.create({
    id: "save-tagged",
    title: "Save with tag",
    contexts: TAG_CONTEXTS,
  });
  for (const tag of tags) {
    chrome.contextMenus.create({
      parentId: "save-tagged",
      id: tagId(serverUrl, tag.id),
      title: tag.name.replaceAll("&", "&&"), // A single & marks an access key.
      contexts: TAG_CONTEXTS,
    });
  }
}

// Context menus outlive the service worker. Serialize refreshes and only
// rebuild when tags change or the extension itself is reloaded.
let menuWork = Promise.resolve();
function refreshMenus(reset = false) {
  menuWork = menuWork.then(async () => {
    const serverUrl = await getServerUrl();
    const { tagMenu } = await chrome.storage.local.get("tagMenu");
    const cached = tagMenu?.serverUrl === serverUrl ? tagMenu.tags : [];
    if (reset || tagMenu?.serverUrl !== serverUrl) {
      await rebuildMenus(serverUrl, cached);
    }
    const tags = await fetchTags(serverUrl);
    const changed = JSON.stringify(tags) !== JSON.stringify(cached);
    if (changed) await rebuildMenus(serverUrl, tags);
    if (tagMenu?.serverUrl !== serverUrl || changed) {
      await chrome.storage.local.set({ tagMenu: { serverUrl, tags } });
    }
    return { serverUrl, tags };
  }).catch(error => console.debug("Keeper: tag refresh unavailable", error));
  return menuWork;
}

function startMenus() {
  chrome.alarms.create(TAG_REFRESH, { periodInMinutes: 5 });
  return refreshMenus(true);
}

chrome.runtime.onInstalled.addListener(startMenus);
chrome.runtime.onStartup.addListener(startMenus);
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === TAG_REFRESH) return refreshMenus();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes.serverUrl) return refreshMenus(true);
});

async function readApi(serverUrl, path) {
  const response = await fetch(serverUrl + path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Server responded " + response.status);
  return response.json();
}

async function handlePopup(msg) {
  if (msg.type === "test-connection") {
    const url = normalizeKeeperServerUrl(msg.url);
    if (!url) throw new Error(INVALID_SERVER_URL_ERROR);
    await fetchTags(url);
    await chrome.storage.sync.set({ serverUrl: url });
    return { serverUrl: url };
  }
  const serverUrl = await getServerUrl();
  if (msg.serverUrl && msg.serverUrl !== serverUrl) {
    throw new Error("Keeper server changed. Reopen the popup.");
  }
  switch (msg.type) {
    case "refresh-tags": {
      const menu = await refreshMenus() ?? (await chrome.storage.local.get("tagMenu")).tagMenu;
      if (menu?.serverUrl !== serverUrl) throw new Error("Tags unavailable");
      const { tags } = menu;
      return { tags: tags.map(tag => ({ id: tagId(serverUrl, tag.id), name: tag.name })) };
    }
    case "sight-info": {
      const [notes, settings] = await Promise.all([
        readApi(serverUrl, "/api/in-sight"), readApi(serverUrl, "/api/settings"),
      ]);
      return { count: notes.length, autoExpire: settings.sightAutoExpire };
    }
    case "save-quick-note": {
      if (!msg.body.trim()) throw new Error("Note is empty");
      const note = await saveNote(serverUrl, msg);
      // The popup may already have closed or been reopened with a newer draft.
      const key = msg.draftKey;
      try {
        if (key && (await chrome.storage.session.get(key))[key]?.version === msg.version) {
          await chrome.storage.session.remove(key);
        }
      } catch (error) {
        // The note has already been committed. Don't prompt a duplicate retry.
        console.warn("Keeper: could not clear the saved draft", error);
      }
      return { ids: [note.id] };
    }
    case "save-tabs":
      return saveTabs(serverUrl, msg.tabs);
    case "undo-capture": {
      const response = await fetch(serverUrl + "/api/notes/trash", {
        method: "POST",
        headers: extensionHeaders,
        body: JSON.stringify({ ids: msg.ids }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("Server responded " + response.status);
      return {};
    }
    default:
      throw new Error("Unknown popup action");
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handlePopup(msg)
    .then(result => sendResponse({ ok: true, ...result }))
    .catch(async error => {
      const message = errorMessage(error);
      if (msg.type !== "sight-info" && msg.type !== "refresh-tags") await storeError(message);
      sendResponse({ ok: false, error: message });
    });
  return true;
});

const badgeTimers = new Map();
async function showBadge(tab, text, color) {
  if (typeof tab?.id !== "number") return;
  const tabId = tab.id;
  // Don't let an earlier success clear this badge.
  clearTimeout(badgeTimers.get(tabId));
  badgeTimers.delete(tabId);
  try {
    await Promise.all([
      chrome.action.setBadgeText({ text, tabId }),
      color && chrome.action.setBadgeBackgroundColor({ color, tabId }),
    ]);
  } catch (error) {
    console.debug("Keeper: the tab closed before its badge changed", error);
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    const note = await buildNote(info, tab);
    const tagged = String(info.menuItemId).startsWith("tag:");
    if (tagged) note.tagIds = [info.menuItemId];
    await saveNote(await getServerUrl(), note);
  } catch (err) {
    console.error("Keeper: failed to save note", err);
    showBadge(tab, "!", "#dc2626");
    await storeError(errorMessage(err));
    return;
  }
  showBadge(tab, "✓", "#16a34a");
  if (tab) badgeTimers.set(tab.id, setTimeout(() => showBadge(tab, ""), 2000));
});
