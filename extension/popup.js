const $ = id => document.getElementById(id);
const editor = $("quickNote");
const save = $("sendQuickNote");
const main = document.querySelector("main");
const TODO_PREFIX = /^\s*todo:\s*/i;
const SIGHT_LIMIT = 5;
const draftKey = chrome.extension.inIncognitoContext ? "privateDraft" : "quickDraft";
const emptyDraft = () => ({ text: "", pinned: false, inSight: false, todo: false, tags: [], page: null });
let draft = emptyDraft();
let serverUrl;
let currentPage;
let tags;
let sight;
let busy = false;

async function request(type, data = {}) {
  try {
    return await chrome.runtime.sendMessage({ type, serverUrl, ...data });
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function feedback(text, label, action, error = false) {
  $("feedback").hidden = !text;
  $("status").textContent = text;
  $("status").classList.toggle("error", error);
  $("action").hidden = !action;
  $("action").textContent = label ?? "";
  $("action").onclick = action ?? null;
}

function showPanel(id) {
  for (const trigger of ["tags", "settings", "tabs"]) {
    const panel = $($(trigger).getAttribute("aria-controls"));
    panel.hidden = id !== trigger;
    $(trigger).setAttribute("aria-expanded", String(!panel.hidden));
  }
  main.hidden = id === "settings";
  if (id === "tags") {
    $("filter").value = "";
    renderChoices();
    $("filter").focus();
  }
  if (id === "settings") {
    $("result").textContent = "";
    loadErrors();
  }
}

for (const id of ["settings", "tags", "tabs"]) {
  $(id).onclick = () => {
    const open = $(id).getAttribute("aria-expanded") === "true";
    showPanel(open ? null : id);
    if (open) editor.focus();
  };
}

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && document.querySelector('[aria-expanded="true"]')) {
    event.preventDefault();
    showPanel(null);
    editor.focus();
  }
});

function renderChoices() {
  const query = $("filter").value.trim().toLowerCase();
  const list = $("choices");
  const scrollTop = list.scrollTop;
  list.replaceChildren();
  const selected = new Set(draft.tags.map(tag => tag.id));
  for (const tag of tags ?? []) {
    if (!tag.name.toLowerCase().includes(query)) continue;
    const button = document.createElement("button");
    button.textContent = tag.name;
    button.setAttribute("aria-pressed", String(selected.has(tag.id)));
    button.onclick = () => {
      if (selected.has(tag.id)) removeTag(tag.id);
      else {
        draft.tags.push(tag);
        changed();
      }
      $("filter").focus();
    };
    list.append(button);
  }
  if (!list.childElementCount) list.textContent = tags === undefined ? "Loading tags…" :
    tags === null ? "Tags unavailable" : query ? "No matching tags" : "No tags yet";
  list.scrollTop = scrollTop;
}

function removeTag(id) {
  draft.tags = draft.tags.filter(tag => tag.id !== id);
  changed();
}

function renderTags() {
  $("chosen").replaceChildren();
  for (const tag of draft.tags) {
    const chip = document.createElement("button");
    chip.textContent = tag.name + " ×";
    chip.setAttribute("aria-label", "Remove " + tag.name);
    chip.onclick = () => removeTag(tag.id);
    $("chosen").append(chip);
  }
  if (!$("picker").hidden) renderChoices();
}

function renderPage() {
  const page = draft.page ?? currentPage;
  $("page").hidden = !page;
  if (!page) return;
  $("page").setAttribute("aria-pressed", String(!!draft.page));
  $("page").title = page.url;
  $("title").textContent = page.title || page.url;
  $("host").textContent = new URL(page.url).host;
}

function isTodo() {
  return draft.todo || TODO_PREFIX.test(draft.text);
}

function bodyText() {
  return draft.text.replace(TODO_PREFIX, "").trim();
}

function updateSave() {
  $("todo").setAttribute("aria-pressed", String(isTodo()));
  editor.placeholder = isTodo() ? "Add a TODO…" : "Take a note…";
  save.disabled = busy || (!draft.page && !bodyText());
  save.firstElementChild.textContent = isTodo() ? "Save TODO" : draft.page && !bodyText() ? "Save page" : "Save note";
}

function renderDraft() {
  if (editor.value !== draft.text) editor.value = draft.text;
  $("pinNote").setAttribute("aria-pressed", String(draft.pinned));
  $("keepInSight").setAttribute("aria-pressed", String(draft.inSight));
  renderTags();
  renderPage();
  updateSave();
}

function changed(typing = false) {
  feedback("");
  draft.version = crypto.randomUUID();
  if (typing) updateSave();
  else renderDraft();
  chrome.storage.session.set({ [draftKey]: draft }).catch(() => {
    feedback("Draft could not be kept after closing.", null, null, true);
  });
}

editor.oninput = () => {
  draft.text = editor.value;
  changed(true);
};
editor.onfocus = () => showPanel(null);
$("filter").oninput = () => {
  $("choices").scrollTop = 0;
  renderChoices();
};
$("filter").onkeydown = event => {
  if (event.key !== "Enter" || event.isComposing || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  $("choices").querySelector("button")?.click();
};
$("page").onclick = () => {
  draft.page = draft.page ? null : currentPage;
  changed();
  editor.focus();
};
$("pinNote").onclick = () => {
  draft.pinned = !draft.pinned;
  changed();
  editor.focus();
};
$("todo").onclick = () => {
  draft.todo = !isTodo();
  draft.text = draft.text.replace(TODO_PREFIX, "");
  changed();
  editor.focus();
};

async function refreshSight() {
  const url = serverUrl;
  const result = await request("sight-info");
  if (serverUrl !== url) return;
  sight = result.ok ? result : null;
  $("count").textContent = sight ? sight.count + "/" + SIGHT_LIMIT : "";
}

$("keepInSight").onclick = () => {
  editor.focus();
  if (!draft.inSight && sight?.count >= SIGHT_LIMIT) {
    feedback("In sight is full. Free a slot on the new tab page.", "Refresh", async () => {
      await refreshSight();
      if (sight?.count < SIGHT_LIMIT) feedback("");
    });
    return;
  }
  draft.inSight = !draft.inSight;
  changed();
  if (draft.inSight && sight) feedback(sight.autoExpire ? "In sight for 7 days" : "In sight until removed");
};

async function refreshTags() {
  const url = serverUrl;
  const result = await request("refresh-tags");
  if (serverUrl !== url) return;
  tags = result.ok ? result.tags.filter(tag => tag.name.toUpperCase() !== "TODO") : null;
  const names = new Map((tags ?? []).map(tag => [tag.id, tag.name]));
  for (const tag of draft.tags) tag.name = names.get(tag.id) ?? tag.name;
  renderTags();
}

async function loadTabs() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const active = tabs.find(tab => tab.active);
  const page = tab => ({ title: tab.title, url: tab.url });
  // Keep the existing batch behavior for local files and browser tabs. Snapshot
  // the URLs now so a retry still corresponds to the counts the user saw.
  const current = active?.url ? [page(active)] : [];
  currentPage = /^https?:\/\//i.test(active?.url) ? current[0] : null;
  const right = active ? tabs.filter(tab => tab.url && tab.index > active.index)
    .sort((a, b) => a.index - b.index).map(page) : [];
  for (const [id, pages] of Object.entries({ current, right, inclusive: [...current, ...right] })) {
    $(id).querySelector("b").textContent = pages.length;
    $(id).disabled = !pages.length || (id === "inclusive" && (!right.length || !current.length));
    $(id).onclick = () => saveTabs(pages);
  }
  $("tabs").disabled = !current.length && !right.length;
  renderPage();
}

function setBusy(value) {
  busy = value;
  main.inert = value;
  $("settings").disabled = value;
  updateSave();
}

function saved(message, ids, previous) {
  const undoUrl = serverUrl;
  async function undo() {
    setBusy(true);
    const result = await request("undo-capture", { ids, serverUrl: undoUrl });
    setBusy(false);
    if (!result.ok) {
      feedback(result.error, "Retry undo", undo, true);
      return;
    }
    if (previous) {
      draft = previous;
      changed();
    }
    feedback("Moved to Trash");
    refreshSight();
    editor.focus();
  }
  feedback(message, "Undo", undo);
}

async function saveDraft() {
  if (busy || (!draft.page && !bodyText())) return;
  showPanel(null);
  setBusy(true);
  feedback("Saving…");
  const todo = isTodo();
  const result = await request("save-quick-note", {
    body: [bodyText(), draft.page?.url].filter(Boolean).join("\n\n"),
    title: draft.page?.title,
    pinned: draft.pinned,
    inSight: draft.inSight,
    todo,
    tagIds: draft.tags.map(tag => tag.id),
    draftKey,
    version: draft.version,
  });
  setBusy(false);
  if (result.ok) {
    const previous = draft;
    draft = emptyDraft();
    renderDraft();
    saved(todo ? "TODO saved" : previous.page ? "Saved with page link" : "Note saved", result.ids, previous);
  } else {
    feedback(result.error, "Retry", saveDraft, true);
  }
  refreshSight();
  editor.focus();
}

async function saveTabs(pages, ids = []) {
  if (busy) return;
  showPanel(null);
  setBusy(true);
  feedback("Saving tabs…");
  const result = await request("save-tabs", { tabs: pages });
  setBusy(false);
  if (!result.ok) {
    feedback(result.error, null, null, true);
    return;
  }
  ids.push(...result.ids);
  if (result.failed.length) {
    feedback(`Saved ${ids.length}, failed ${result.failed.length}`, "Retry failed", () => saveTabs(result.failed, ids), true);
    return;
  }
  saved(ids.length === 1 ? "Saved 1 tab" : `Saved ${ids.length} tabs as separate notes`, ids);
}

save.onclick = saveDraft;
main.onkeydown = event => {
  if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey) || event.isComposing) return;
  event.preventDefault();
  saveDraft();
};

async function loadErrors() {
  const { recentErrors = [] } = await chrome.storage.local.get("recentErrors");
  $("errors").hidden = recentErrors.length === 0;
  $("history").replaceChildren();
  for (const error of recentErrors) {
    const row = document.createElement("div");
    row.textContent = new Date(error.time).toLocaleString() + " · " + error.message;
    $("history").append(row);
  }
}

$("clear").onclick = async () => {
  await chrome.storage.local.remove("recentErrors");
  loadErrors();
};

$("connection").onsubmit = async event => {
  event.preventDefault();
  $("save").disabled = true;
  $("result").textContent = "Testing connection…";
  const result = await request("test-connection", { url: $("serverUrl").value });
  $("save").disabled = false;
  $("result").classList.toggle("error", !result.ok);
  $("result").textContent = result.ok ? "Connected and saved" : result.error;
  if (result.ok) {
    if (serverUrl !== result.serverUrl) feedback("");
    serverUrl = result.serverUrl;
    $("serverUrl").value = serverUrl;
    refreshTags();
    refreshSight();
  }
  loadErrors();
};

async function start() {
  if (/Mac/.test(navigator.platform)) $("quickNoteHint").textContent = "⌘ ↵";
  const [config, stored] = await Promise.all([
    chrome.storage.sync.get({ serverUrl: "http://localhost:3001" }),
    chrome.storage.session.get(draftKey),
  ]);
  serverUrl = config.serverUrl;
  $("serverUrl").value = serverUrl;
  if (stored[draftKey]) {
    // Typing can start before storage answers. Add it to the end, where the
    // cursor would have been.
    const early = draft.text;
    draft = stored[draftKey];
    draft.text += early;
    if (early) changed();
  }
  renderDraft();
  loadTabs();
  refreshTags();
  refreshSight();
}

// Some browsers give the popup focus after its first frame.
function focusNote() {
  if (document.activeElement === document.body) editor.focus();
}
window.addEventListener("focus", focusNote, { once: true });
requestAnimationFrame(focusNote);
start();
