# Keeper

## 1. Overview & Goals

### Problem Statement
Google Keep provides excellent low-friction note capture, but makes it difficult to export notes for long-term storage elsewhere. This app aims to be a better "dumping ground" for quick snippets, links, and ideas.

### Core Philosophy
**"Zero friction in, easy out"**

- Notes should be captured instantly with minimal UI interaction
- Inbox-first mentality: chronological stream of captured thoughts
- Export workflow is first-class, not an afterthought
- Single-user browser app (no authentication needed)

### What This App Is
A temporary holding area for:
- Text snippets and thoughts
- URLs and links
- Quick task lists (checkboxes)
- Images (screenshots, clipboard pastes)
- Ideas that will eventually move to long-term storage

---

## 2. MVP Feature Set

### 2.1 Note Creation & Structure

**Zero-Click Entry:**
- App opens with "Quick Add" field auto-focused
- Auto-save on blur (lose focus = instant save)
- No "Create Note" button needed

**Note Fields:**
- `title` (optional)
- `body` (required): Plain text stored as Markdown
- `tags`: Array of tag associations
- `created_at`, `updated_at`: Timestamps
- `revision`: Detects edits based on an older copy

**Image Support:**
- Paste, drop or choose files
- Store files under the server data directory's `media/` folder
- Reference via `media` table linked to notes

### 2.2 Organization & Discovery

**Default View:**
- Chronological stream (inbox mentality)
- Most recently updated notes first, below pinned notes

**Sidebar:**
- Clickable list of all tags
- Click tag → filter to notes with that tag

**Smart Views:**
- **"Untagged" view**: Shows notes with no tags
- **"Links" view**: Shows notes containing URLs
  - Uses `has_links` boolean flag for fast filtering
- **"Reminders" view**: Shows notes with a scheduled reminder
  - Due unread reminders appear first and add a badge to the sidebar tab
  - Opening the view acknowledges currently due reminders
- **"TODO" view**: Shows open notes with the TODO tag. Completing one archives it
- **"Duplicates" view**: Groups notes with identical bodies
- **"In sight"**: Up to five notes shown on the new tab page, with optional expiry

**Full-Text Search:**
- Global search bar (⌘/Ctrl+/, or ⌘/Ctrl+F outside text fields and dialogs)
- Searches both title and body fields
- Filters by tags, links, tag count, duplicates and location
- Uses SQLite FTS5 for performance

### 2.3 Tag Management

**Separate Tag Editor UI:**
- Click on note → Tag editor appears
- Add tags via dedicated UI (not just auto-detection)
- Remove tags from notes
- Rename tags across all notes

**Visual Display:**
- Tag chips/badges on note cards
- Sidebar shows all tags used in system

### 2.4 Markdown Rendering

**Storage Format:**
- Body field stores plain text Markdown

**Display:**
- Note cards show rendered Markdown
- The note editor shows raw text, with a live preview below when the note contains images

**Interactive Checkboxes:**
- `[ ]` renders as unchecked checkbox (clickable)
- `[x]` renders as checked checkbox (clickable)
- Clicking checkbox updates underlying Markdown

### 2.5 Export System

**Multi-Select:**
- Ctrl/Cmd-click or use the card's selection control to toggle a note
- Shift-click selects a range. Dragging across empty space selects with a rectangle
- Ctrl/Cmd+A selects every note in the current view

**Export Options:**
- **Copy to clipboard** or **Download .txt**
- **Text**: Concatenate note bodies, separated by `\n` or `\n\n`
- **URLs**: Extract unique links, optionally sorted
- Expect this feature to be expanded later, develop it with expansion in mind.

**"Burn After Export" Feature:**
- Offered only after the current selection has been copied or downloaded
- Moves the notes to Trash. Exporting from Trash deletes them permanently
- After exporting only URLs, offered only if the notes hold nothing but links
- Maintains "inbox zero" workflow

### 2.6 Reminders

- A note can have one fixed-instant reminder
- The user selects a date and time in the browser's local time zone
- Keeper stores the resolved instant as UTC epoch milliseconds, plus the original IANA time zone and local wall time for display and editing context
- Changing time zones does not move the reminder's instant
- The server durably marks reminders as surfaced, broadcasts changes over SSE, and catches up overdue reminders after restart or system sleep
- Trashed notes do not surface reminders; restoring one makes an overdue reminder eligible again

---

## 3. Data Model

`src/db/schema.ts` is the source of truth. `src/db/migrations.ts` upgrades existing databases.

### Tables
- `notes`: UUID, title, Markdown body, flags for links, pinned, archived and trashed, timestamps and a revision counter
- `notes_fts`: FTS5 index over title and body, kept in sync by triggers
- `tags` and `note_tags`: Unique tag names with optional icons, joined many-to-many
- `media`: Attachment records pointing to files in `DATA_DIR/media`
- `reminders`: At most one fixed-instant reminder per note
- `todo_snoozes`: Open TODOs hidden from new tabs until a given time
- `in_sight`: The notes on the new tab page and their optional expiry. Archiving or trashing a note removes it
- `note_links`: Extracted URLs and their position in a note
- `link_metadata` and `link_metadata_jobs`: Cached preview data and background fetch attempts
- `auto_tag_rules` and `auto_tag_rule_tags`: URL autotagging rules
- `mobile_captures`: Receipts that make retried Android uploads safe
- `app_settings`: User-visible app settings

Rows that belong to a note cascade when the note is permanently deleted.

---

## 4. Technical Architecture

### Frontend
- **Framework**: React with TanStack Router and TanStack Query
- **Markdown**: Markdown rendering with sanitized preview output
- **UI Philosophy**: Search-first, low-friction interface

### Server/API Layer
- **Server**: Fastify
- **Database**: `better-sqlite3`
- **Media**: Filesystem-backed files under `DATA_DIR/media`
- **Backup/Restore**: Keeper archive containing a SQLite snapshot plus media files

### Storage Layer

**SQLite + Filesystem:**
- SQLite lives in the configured server data directory
- Images and other uploaded media are stored as files in `DATA_DIR/media`
- Media records in SQLite link files to notes and enable cleanup/backup

### Data Flow

**Client ↔ Fastify API:**
- The React app talks to `/api/*` endpoints through the typed client
- Fastify routes call the `KeeperDB` interface
- Server-sent events notify the app when background work or extension capture should refresh client state

**Image Paste Workflow:**
1. Clipboard paste event in the note editor
2. Upload to `/api/media`
3. Server writes `DATA_DIR/media/[uuid].[ext]`
4. Server stores reference in `media` table with `note_id`
5. Markdown references the attachment as `media://[uuid]`, rendered through `/api/media/[uuid]`

New notes with images upload the text and files together in one multipart request to `/api/notes`.

**Search:**
- FTS5 queries for full-text search
- SQL queries for smart views (untagged, links)

**Link Previews:**
- Note bodies are scanned for URLs after create/update
- Background jobs fetch preview metadata when link preview fetching is enabled
- Preview display can be independently disabled in settings

---

## 5. Key Workflows

### Quick Capture
1. User opens app → Quick Add field is auto-focused
2. User types note content
3. User clicks away → Note created instantly
4. Note appears at top of chronological stream
5. Mosaic/masonry layout for note display, not a single column layout

### Tagging
1. User clicks on note → Tag editor appears with the text-edit area, or uses the label button on a card
2. User adds/removes tags via UI
3. Tags saved to `note_tags` junction table
4. Sidebar tag list updates automatically

### Full-Text Search
1. User presses ⌘/Ctrl+/ or ⌘/Ctrl+F (or clicks search bar)
2. Type query
3. SQLite FTS5 searches title + body
4. Results filter in real-time

### Export & Burn
1. User selects notes, for example with Ctrl/Cmd+A in the Untagged view
2. User clicks "Export" button
3. User copies the preview to the clipboard or downloads it as .txt
4. The dialog then offers to move the exported notes to Trash

### Backup & Restore
1. User opens settings
2. User downloads a Keeper archive containing a SQLite snapshot and, optionally, media files
3. User can restore an archive, replacing the current database and media directory after a pre-restore backup is created

### Checklists
1. User types `- [ ] item` in a note
2. The card renders it as a checkbox
3. Clicking the checkbox updates the note's Markdown

---

## 6. Out of Scope (MVP)

The following features are explicitly deferred or not wanted:

- Multi-user support / authentication
- Audio notes
- Drawing features
- Version history for notes
- Rich text editor (Markdown-only is intentional)

---

## 7. Success Criteria

The MVP is complete when:

1. ✅ User can open app and immediately start typing a note
2. ✅ Notes save automatically on blur
3. ✅ Full-text search works on 500+ notes without lag
4. ✅ Images can be pasted from clipboard and display in notes
5. ✅ User can tag notes and filter by tag
6. ✅ "Untagged" view shows notes missing tags
7. ✅ "Links" view shows notes containing URLs
8. ✅ Markdown preview works with interactive checkboxes
9. ✅ User can multi-select notes and export to clipboard/.txt
10. ✅ "Burn after export" feature successfully deletes exported notes

---

## 8. Implementation Notes

### Performance Targets
- Search latency: < 100ms for FTS queries on 1000 notes
- Note save: < 50ms (perception of instant save)
- Image paste: < 200ms to upload and store media locally on normal home-network/dev-machine conditions

### Browser Compatibility
The user only uses Vivaldi so that's the priority.
But we should be able to support Chromium browsers and Firefox.
I don't care about Safari or any other browser.
