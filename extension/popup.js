const DEFAULT_SERVER_URL = "http://localhost:3001";
const INVALID_SERVER_URL_ERROR = "Use http://localhost:<port>, for example http://localhost:3001.";

const quickNoteInput = document.getElementById("quickNote");
const pinNote = document.getElementById("pinNote");
const keepInSight = document.getElementById("keepInSight");
const sendQuickNoteBtn = document.getElementById("sendQuickNote");
const serverUrlInput = document.getElementById("serverUrl");
const saveBtn = document.getElementById("save");
const saveRightInclusiveBtn = document.getElementById("saveRightInclusive");
const saveRightExclusiveBtn = document.getElementById("saveRightExclusive");
const statusEl = document.getElementById("status");
const errorsEl = document.getElementById("errors");

function showStatus(text, ok) {
  statusEl.textContent = text;
  statusEl.className = ok ? "ok" : "err";
}

function normalizeKeeperServerUrl(value) {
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

function testConnection(url) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "test-connection", url }, (response) => {
      resolve(response ?? { ok: false, error: chrome.runtime.lastError?.message || "No response" });
    });
  });
}

function saveRightwardTabs(includeCurrent) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "save-rightward-tabs", includeCurrent }, (response) => {
      resolve(response ?? { ok: false, error: chrome.runtime.lastError?.message || "No response" });
    });
  });
}

function saveQuickNote(body) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "save-quick-note", body, pinned: pinNote.checked, inSight: keepInSight.checked }, (response) => {
      resolve(response ?? { ok: false, error: chrome.runtime.lastError?.message || "No response" });
    });
  });
}

function setTabActionBusy(busy) {
  saveRightInclusiveBtn.disabled = busy;
  saveRightExclusiveBtn.disabled = busy;
}

function setQuickNoteBusy(busy) {
  pinNote.disabled = busy;
  keepInSight.disabled = busy;
  quickNoteInput.disabled = busy;
  sendQuickNoteBtn.disabled = busy;
}

function formatTime(ts) {
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "unknown";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

function renderErrors(errors) {
  errorsEl.replaceChildren();
  if (!errors || errors.length === 0) return;

  const heading = document.createElement("h3");
  heading.textContent = "Recent errors";
  errorsEl.appendChild(heading);

  for (const e of errors) {
    const item = document.createElement("div");
    item.className = "error-item";
    const msg = document.createElement("span");
    msg.className = "msg";
    msg.textContent = e.message;
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = " " + formatTime(e.time);
    item.append(msg, time);
    errorsEl.appendChild(item);
  }

  const clearBtn = document.createElement("button");
  clearBtn.id = "clear-errors";
  clearBtn.textContent = "Clear";
  clearBtn.addEventListener("click", () => {
    chrome.storage.local.remove("recentErrors", () => renderErrors([]));
  });
  errorsEl.appendChild(clearBtn);
}

// Opening the popup also picks up tag edits without waiting for the next alarm.
chrome.runtime.sendMessage({ type: "refresh-tags" }, () => { void chrome.runtime.lastError; });

// Load saved URL and recent errors
chrome.storage.sync.get({ serverUrl: DEFAULT_SERVER_URL }, (result) => {
  serverUrlInput.value = result.serverUrl;
});
chrome.storage.local.get("recentErrors", (result) => {
  renderErrors(result.recentErrors);
});

function focusQuickNote() {
  if (!quickNoteInput.disabled) quickNoteInput.focus();
}

// Browser action popups can gain window focus after their scripts run. Cover both
// that lifecycle and browsers where the popup is already focused by the first frame.
window.addEventListener("focus", focusQuickNote, { once: true });
requestAnimationFrame(focusQuickNote);

saveBtn.addEventListener("click", async () => {
  const inputUrl = serverUrlInput.value.trim();
  if (!inputUrl) {
    showStatus("URL is required", false);
    return;
  }

  const url = normalizeKeeperServerUrl(inputUrl);
  if (url === null) {
    showStatus(INVALID_SERVER_URL_ERROR, false);
    return;
  }

  showStatus("Testing connection...", true);

  const result = await testConnection(url);
  if (result.ok) {
    chrome.storage.sync.set({ serverUrl: url });
    serverUrlInput.value = url;
    showStatus("Connected and saved", true);
  } else {
    showStatus(result.error || "Could not reach server", false);
  }
});

async function handleSaveRightwardTabs(includeCurrent) {
  setTabActionBusy(true);
  showStatus("Sending tabs to Keeper...", true);

  try {
    const result = await saveRightwardTabs(includeCurrent);
    if (result.ok) {
      const count = result.saved ?? 0;
      showStatus(`Sent ${count} tab${count === 1 ? "" : "s"} to Keeper`, true);
    } else {
      showStatus(result.error || "Could not send tabs", false);
      chrome.storage.local.get("recentErrors", (stored) => {
        renderErrors(stored.recentErrors);
      });
    }
  } finally {
    setTabActionBusy(false);
  }
}

async function handleSaveQuickNote() {
  const body = quickNoteInput.value.trim();
  if (!body) {
    showStatus("Note is empty", false);
    quickNoteInput.focus();
    return;
  }

  setQuickNoteBusy(true);
  showStatus("Sending note to Keeper...", true);

  let shouldRefocus = false;
  try {
    const result = await saveQuickNote(body);
    if (result.ok) {
      quickNoteInput.value = "";
      pinNote.checked = false;
      keepInSight.checked = false;
      showStatus("Sent note to Keeper", true);
      shouldRefocus = true;
    } else {
      showStatus(result.error || "Could not send note", false);
      chrome.storage.local.get("recentErrors", (stored) => {
        renderErrors(stored.recentErrors);
      });
      shouldRefocus = true;
    }
  } finally {
    setQuickNoteBusy(false);
    if (shouldRefocus) quickNoteInput.focus();
  }
}

sendQuickNoteBtn.addEventListener("click", () => {
  handleSaveQuickNote();
});

quickNoteInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) return;
  event.preventDefault();
  handleSaveQuickNote();
});

saveRightInclusiveBtn.addEventListener("click", () => {
  handleSaveRightwardTabs(true);
});

saveRightExclusiveBtn.addEventListener("click", () => {
  handleSaveRightwardTabs(false);
});
