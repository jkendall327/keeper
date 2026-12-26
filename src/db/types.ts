// ── Data types ──────────────────────────────────────────────

declare const noteIdBrand: unique symbol;

export type NoteId = string & { readonly [noteIdBrand]: true };

export function toNoteId(value: string): NoteId {
  return value as NoteId;
}

export function toNoteIds(values: string[]): NoteId[] {
  return values.map(toNoteId);
}

export class RevisionConflict extends Error {
  readonly current: NoteWithTags | null;
  constructor(current: NoteWithTags | null) {
    super("Note changed on another device");
    this.current = current;
  }
}

export interface MobileState {
  id: NoteId;
  revision: number;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  trashed: boolean;
}

export interface Note {
  todoCompleted?: boolean;
  revision?: number;
  id: NoteId;
  title: string;
  body: string;
  has_links: boolean;
  pinned: boolean;
  archived: boolean;
  trashed: boolean;
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: number;
  name: string;
  icon: string | null;
}

export const TODO_TAG = "TODO";

export function isTodoTag(tag: Pick<Tag, "name">): boolean {
  return tag.name.toUpperCase() === TODO_TAG;
}

// A new database has no TODO tag yet. Tag pickers only submit names.
export function tagOptions(tags: Tag[]): Tag[] {
  return tags.some(isTodoTag) ? tags : [{ id: -1, name: TODO_TAG, icon: null }, ...tags];
}

export interface TodoPreview {
  total: number;
  items: { id: NoteId; label: string; dueAt: number | null }[];
}

export type TodoChange = { completed: boolean } | { snoozedUntil: number | null };

export interface NoteTag {
  note_id: NoteId;
  tag_id: number;
}

export type NewMedia = Pick<Media, "id" | "mime_type" | "filename">;

export interface Media {
  id: string;
  note_id: NoteId;
  mime_type: string;
  filename: string;
  created_at: string;
}

export type LinkMetadataStatus = "found" | "missing" | "error";

export interface LinkMetadata {
  url: string;
  image_url: string | null;
  image_alt: string | null;
  image_width: number | null;
  image_height: number | null;
  title: string | null;
  site_name: string | null;
  canonical_url: string | null;
  type: string | null;
  status: LinkMetadataStatus;
  failure_reason: string | null;
  fetched_at: string;
  updated_at: string;
}

export interface LinkMetadataJob {
  url: string;
  attempts: number;
  next_run_at: string;
  last_error: string | null;
}

export interface Reminder {
  id: string;
  note_id: NoteId;
  due_at_utc_ms: number;
  scheduled_time_zone: string;
  scheduled_local: string;
  surfaced_at_utc_ms: number | null;
  acknowledged_at_utc_ms: number | null;
  created_at: string;
  updated_at: string;
}

export interface ReminderWithNote extends Reminder {
  note: NoteWithTags;
}

export interface ReminderSummary {
  unreadCount: number;
}

export interface NoteWithTags extends Note {
  tags: Tag[];
  link_metadata: LinkMetadata[];
}

export type NoteResolveResult =
  | { id: NoteId; status: "found"; note: NoteWithTags }
  | { id: NoteId; status: "missing"; note: null };

/** Default icon for tags without a custom icon */
export function tagDisplayIcon(tag: Tag): string {
  return tag.icon ?? (isTodoTag(tag) ? "check_circle" : "label");
}

export interface SearchResult extends NoteWithTags {
  rank: number;
}

export interface SearchFilters {
  tags?: number[];
  match?: "any";
  count?: "none" | "multiple";
  links?: true;
  scope?: "inbox" | "archive" | "trash";
  duplicates?: true;
}

export interface SearchOptions extends SearchFilters {
  trashed?: boolean;
}

export interface AutoTagRule {
  id: number;
  pattern: string;
  tagNames: string[];
  created_at: string;
  updated_at: string;
}

export interface AutoTagRuleInput {
  pattern: string;
  tagNames: string[];
}

export interface UpdateAutoTagRuleInput extends AutoTagRuleInput {
  id: number;
}

export interface AutoTagRunResult {
  matchedNoteCount: number;
  archivedNoteCount: number;
  appliedTagCount: number;
}

export interface ArchiveTaggedNotesResult {
  archivedIds: NoteId[];
  archivedNoteCount: number;
}

export const DEFAULT_EXTENSION_TITLE_MAX_LENGTH = 120;
export const MIN_EXTENSION_TITLE_MAX_LENGTH = 4;
export const MAX_EXTENSION_TITLE_MAX_LENGTH = 500;
export const DEFAULT_POPULAR_TAG_SUGGESTION_LIMIT = 5;
export const MIN_POPULAR_TAG_SUGGESTION_LIMIT = 1;
export const MAX_POPULAR_TAG_SUGGESTION_LIMIT = 50;

export function normalizePopularTagSuggestionLimit(value: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error("Popular tag suggestion count must be a whole number");
  }
  if (value < MIN_POPULAR_TAG_SUGGESTION_LIMIT || value > MAX_POPULAR_TAG_SUGGESTION_LIMIT) {
    throw new Error(
      `Popular tag suggestion count must be between ${String(MIN_POPULAR_TAG_SUGGESTION_LIMIT)} and ${String(MAX_POPULAR_TAG_SUGGESTION_LIMIT)}`,
    );
  }
  return value;
}

export interface AppSettings {
  extensionTitleMaxLength: number;
  extensionBadgeEnabled: boolean;
  linkPreviewFetchEnabled: boolean;
  linkPreviewDisplayEnabled: boolean;
  popularTagSuggestionsEnabled: boolean;
  popularTagSuggestionLimit: number;
  sightAutoExpire: boolean;
  quickAddAutofocusEnabled: boolean;
  cleanupAutoTagRulesEnabled: boolean;
  cleanupArchiveTaggedEnabled: boolean;
  advancedModeEnabled: boolean;
}

export interface UpdateAppSettingsInput {
  extensionTitleMaxLength?: number;
  extensionBadgeEnabled?: boolean;
  linkPreviewFetchEnabled?: boolean;
  linkPreviewDisplayEnabled?: boolean;
  popularTagSuggestionsEnabled?: boolean;
  popularTagSuggestionLimit?: number;
  sightAutoExpire?: boolean;
  quickAddAutofocusEnabled?: boolean;
  cleanupAutoTagRulesEnabled?: boolean;
  cleanupArchiveTaggedEnabled?: boolean;
  advancedModeEnabled?: boolean;
}

// ── Input types ─────────────────────────────────────────────

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"];
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
export const SIGHT_LIMIT = 5;
export const SIGHT_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

export interface SightNote extends Note {
  expiresAt: number | null;
}

export class SightConflict extends Error {}

export interface CreateNoteInput {
  pinned?: boolean;
  inSight?: boolean;
  replaceSightId?: NoteId;
  title?: string;
  body: string;
  initialTagNames?: string[];
}

/** What deleting a tag removed, so that Undo can put it back. */
export interface DeletedTag extends Tag {
  noteIds: NoteId[];
  /** Progress kept only while a note is a TODO. */
  todos: { id: NoteId; snoozedUntil: number | null; archivedBefore: number | null }[];
}

export interface UpdateNoteInput {
  revision?: number | undefined;
  id: NoteId;
  title?: string;
  body?: string;
}

export interface StoreMediaInput {
  noteId: NoteId;
  mimeType: string;
  data: ArrayBuffer;
}

export interface SetReminderInput {
  noteId: NoteId;
  dueAtUtcMs: number;
  scheduledTimeZone: string;
  scheduledLocal: string;
}

// ── DB API contract ─────────────────────────────────────────

export interface KeeperDB {
  getMobileNotes(includeTrash?: boolean): Promise<(MobileState & { updated_at: string })[]>;
  applyMobileEdit(operation: string, fingerprint: string, base: MobileState, next: MobileState): Promise<"applied" | "duplicate" | "conflict">;
  createMobileNote(id: NoteId, fingerprint: string, input: CreateNoteInput, images: NewMedia[]): Promise<"created" | "duplicate" | "conflict">;
  // Notes CRUD
  createNote(input: CreateNoteInput, images?: NewMedia[]): Promise<NoteWithTags>;
  getNote(id: NoteId): Promise<NoteWithTags | null>;
  resolveNotes(ids: NoteId[]): Promise<NoteResolveResult[]>;
  getOpenTodos(): Promise<NoteWithTags[]>;
  getTodoPreview(now: number): Promise<TodoPreview>;
  updateTodo(id: NoteId, change: TodoChange): Promise<boolean>;
  getInSight(): Promise<SightNote[]>;
  keepInSight(id: NoteId, replaceId?: NoteId, autoExpire?: boolean, restoreExpiry?: number | null): Promise<void>;
  dismissFromSight(id: NoteId): Promise<void>;
  getAllNotes(): Promise<NoteWithTags[]>;
  updateNote(input: UpdateNoteInput): Promise<NoteWithTags>;
  deleteNote(id: NoteId): Promise<void>;
  deleteNotes(ids: NoteId[]): Promise<void>;
  archiveNotes(ids: NoteId[], archived?: boolean): Promise<NoteId[]>;
  togglePinNote(id: NoteId): Promise<NoteWithTags>;
  toggleArchiveNote(id: NoteId): Promise<NoteWithTags & { reopenedTodo?: boolean }>;

  // Tags
  addTag(noteId: NoteId, tagName: string): Promise<NoteWithTags>;
  removeTag(noteId: NoteId, tagName: string): Promise<NoteWithTags>;
  addTagToNotes(noteIds: NoteId[], tagName: string): Promise<void>;
  removeTagFromNotes(noteIds: NoteId[], tagName: string): Promise<void>;
  getPopularTagSuggestions(noteId: NoteId, limit: number): Promise<Tag[]>;
  renameTag(oldName: string, newName: string): Promise<void>;
  updateTagIcon(tagId: number, icon: string | null): Promise<void>;
  deleteTag(tagId: number): Promise<DeletedTag | null>;
  restoreTag(tag: DeletedTag): Promise<void>;
  getAllTags(): Promise<Tag[]>;

  // Search
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;

  // Trash
  trashNote(id: NoteId): Promise<void>;
  trashNotes(ids: NoteId[]): Promise<void>;
  restoreNote(id: NoteId): Promise<void>;
  restoreNotes(ids: NoteId[]): Promise<void>;
  getTrashedNotes(): Promise<NoteWithTags[]>;

  // Smart views
  getUntaggedNotes(): Promise<NoteWithTags[]>;
  getLinkedNotes(): Promise<NoteWithTags[]>;
  getDuplicateNotes(): Promise<NoteWithTags[]>;
  deduplicateNotes(): Promise<{ removedNoteCount: number }>;
  getNotesForTag(tagId: number): Promise<NoteWithTags[]>;
  getArchivedNotes(): Promise<NoteWithTags[]>;

  // Reminders
  getReminder(noteId: NoteId): Promise<Reminder | null>;
  getReminders(): Promise<ReminderWithNote[]>;
  getReminderSummary(): Promise<ReminderSummary>;
  setReminder(input: SetReminderInput): Promise<Reminder>;
  deleteReminder(noteId: NoteId): Promise<void>;
  surfaceDueReminders(currentTimeUtcMs: number): Promise<number>;
  acknowledgeDueReminders(currentTimeUtcMs: number): Promise<number>;
  getNextReminderDueAt(): Promise<number | null>;

  // Autotag rules
  getAutoTagRules(): Promise<AutoTagRule[]>;
  createAutoTagRule(input: AutoTagRuleInput): Promise<AutoTagRule>;
  updateAutoTagRule(input: UpdateAutoTagRuleInput): Promise<AutoTagRule>;
  deleteAutoTagRule(id: number): Promise<void>;
  runAutoTagRules(): Promise<AutoTagRunResult>;
  archiveTaggedNotes(): Promise<ArchiveTaggedNotesResult>;

  // App settings
  getAppSettings(): Promise<AppSettings>;
  updateAppSettings(input: UpdateAppSettingsInput): Promise<AppSettings>;

  // Media
  storeMedia(input: StoreMediaInput): Promise<Media>;
  getMedia(id: string): Promise<ArrayBuffer | null>;
  deleteMedia(id: string): Promise<void>;
  getMediaForNote(noteId: NoteId): Promise<Media[]>;

  // Link metadata
  getLinkMetadata(url: string): Promise<LinkMetadata | null>;
  upsertLinkMetadata(input: Partial<LinkMetadata> & Pick<LinkMetadata, "url" | "status">): Promise<LinkMetadata>;
  enqueueLinkMetadataJobsForUrls(urls: string[]): Promise<number>;
  enqueueMissingLinkMetadataJobs(): Promise<number>;
  claimNextLinkMetadataJob(now: string): Promise<LinkMetadataJob | null>;
  completeLinkMetadataJob(input: Partial<LinkMetadata> & Pick<LinkMetadata, "url" | "status">): Promise<LinkMetadata>;
  failLinkMetadataJob(url: string, error: string): Promise<void>;
}
