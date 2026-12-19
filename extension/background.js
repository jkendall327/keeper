const DEFAULT_SERVER_URL = "http://localhost:3001";
const INVALID_SERVER_URL_ERROR = "Server URL must be http://localhost:<port>.";
const MAX_ERRORS = 3;

async function storeError(message) {
  const { recentErrors = [] } = await chrome.storage.local.get("recentErrors");
  recentErrors.unshift({ message, time: Date.now() });
  if (recentErrors.length > MAX_ERRORS) recentErrors.length = MAX_ERRORS;
  await chrome.storage.local.set({ recentErrors });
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

async function saveNote({ title, body, pinned, inSight }, tagMenuId) {
  const serverUrl = await getServerUrl();
  const payload = { body: body.trimEnd() };
  if (tagMenuId !== undefined) {
    // Resolve by ID at capture time, so a stale menu cannot recreate a deleted tag.
    const tags = await fetchTags(serverUrl);
    const tag = tags.find(item => tagId(serverUrl, item.id) === tagMenuId);
    if (!tag) throw new Error("This tag is no longer available. Choose another tag.");
    payload.initialTagNames = [tag.name];
  }
  if (title) payload.title = title;
  if (pinned === true) payload.pinned = true;
  if (inSight === true) payload.inSight = true;
  const response = await fetch(`${serverUrl}/api/notes`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Keeper-Source": "extension",
    },
    body: JSON.stringify(payload),
  });
  if (response.status === 409 && inSight) {
    throw new Error("In sight is full. Remove a note on the new tab page and try again.");
  }
  if (!response.ok) {
    throw new Error(`Server responded ${response.status}`);
  }
  return response.json();
}

async function saveRightwardTabs({ includeCurrent }) {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const activeTab = tabs.find((tab) => tab.active);
  if (!activeTab) {
    throw new Error("No active tab found");
  }

  const startIndex = activeTab.index + (includeCurrent ? 0 : 1);
  const tabsToSave = tabs
    .filter((tab) => tab.index >= startIndex)
    .sort((a, b) => a.index - b.index)
    .filter((tab) => typeof tab.url === "string" && tab.url.length > 0);

  let saved = 0;
  let failed = 0;

  for (const tab of tabsToSave) {
    try {
      await saveNote({ title: tab.title || undefined, body: tab.url });
      saved += 1;
    } catch (err) {
      failed += 1;
      console.error("Keeper: failed to save tab", tab.url, err);
    }
  }

  if (failed > 0) {
    throw new Error(`Saved ${saved} tab${saved === 1 ? "" : "s"}, failed ${failed}`);
  }

  return { saved, failed };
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

async function buildNote(info, tab) {
  if (info.menuItemId === "save-page") {
    return { title: tab.title || undefined, body: tab.url || "" };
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
    return { body: info.srcUrl || "" };
  }
  if (info.menuItemId === "save-link") {
    return { body: info.linkUrl || "" };
  }
  if (info.menuItemId === "save-selection" || info.selectionText) {
    const pageSelection = await getPageSelectionText(info, tab);
    return { body: pageSelection || info.selectionText || "" };
  }
  // A linked image exposes both URLs. Prefer the image for tagged captures.
  if (info.srcUrl && (!info.mediaType || info.mediaType === "image")) return { body: info.srcUrl };
  if (info.linkUrl) return { body: info.linkUrl };
  // Page save
  return { title: tab.title || undefined, body: tab.url || "" };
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
    title: "Keep image in sight for 3 days",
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
      title: tag.name,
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "refresh-tags") {
    refreshMenus().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "test-connection") {
    const url = normalizeKeeperServerUrl(msg.url);
    if (url === null) {
      sendResponse({ ok: false, error: INVALID_SERVER_URL_ERROR });
      return false;
    }
    fetch(`${url}/api/notes`, { method: "GET" })
      .then((res) => sendResponse({ ok: res.ok }))
      .catch(() => {
        storeError(`Could not reach ${url}`);
        sendResponse({ ok: false, error: "unreachable" });
      });
    return true; // keep channel open for async sendResponse
  }

  if (msg.type === "save-rightward-tabs") {
    saveRightwardTabs({ includeCurrent: msg.includeCurrent === true })
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch(async (err) => {
        const message = err.message || String(err);
        await storeError(message);
        sendResponse({ ok: false, error: message });
      });
    return true;
  }

  if (msg.type === "save-quick-note") {
    const body = typeof msg.body === "string" ? msg.body.trim() : "";
    if (!body) {
      sendResponse({ ok: false, error: "Note is empty" });
      return false;
    }

    saveNote({ body, pinned: msg.pinned, inSight: msg.inSight })
      .then(() => sendResponse({ ok: true }))
      .catch(async (err) => {
        const message = err.message || String(err);
        await storeError(message);
        sendResponse({ ok: false, error: message });
      });
    return true;
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    const note = await buildNote(info, tab);
    const tagged = String(info.menuItemId).startsWith("tag:");
    await saveNote(note, tagged ? info.menuItemId : undefined);
    chrome.action.setBadgeText({ text: "✓", tabId: tab.id });
    chrome.action.setBadgeBackgroundColor({ color: "#16a34a", tabId: tab.id });
    setTimeout(() => chrome.action.setBadgeText({ text: "", tabId: tab.id }), 2000);
  } catch (err) {
    console.error("Keeper: failed to save note", err);
    chrome.action.setBadgeText({ text: "!", tabId: tab.id });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626", tabId: tab.id });
    await storeError(err.message || String(err));
  }
});
