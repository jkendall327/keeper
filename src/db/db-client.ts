import type {
  AppSettings,
  ArchiveTaggedNotesResult,
  AutoTagRule,
  AutoTagRuleInput,
  AutoTagRunResult,
  CreateNoteInput,
  DeletedTag,
  LinkMetadata,
  Media,
  NoteId,
  NoteResolveResult,
  NoteWithTags,
  Reminder,
  ReminderSummary,
  ReminderWithNote,
  SearchOptions,
  SearchResult,
  SightNote,
  TodoPreview,
  TodoChange,
  StoreMediaInput,
  SetReminderInput,
  Tag,
  UpdateAppSettingsInput,
  UpdateAutoTagRuleInput,
  UpdateNoteInput,
} from './types.ts';

import { RevisionConflict } from './types.ts';

type FetchFn = typeof fetch;

export type NoteDraft = CreateNoteInput & { images?: File[] };

export interface RequestOptions {
  signal?: AbortSignal;
}

type SearchRequestOptions = RequestOptions & SearchOptions;

export interface KeeperClient {
  todos: {
    list(options?: RequestOptions): Promise<NoteWithTags[]>;
    preview(options?: RequestOptions): Promise<TodoPreview>;
    update(id: NoteId, change: TodoChange): Promise<void>;
  };
  sight: {
    list(options?: RequestOptions): Promise<SightNote[]>;
    keep(id: NoteId, replaceId?: NoteId, autoExpire?: boolean, restoreExpiry?: number | null): Promise<void>;
    dismiss(id: NoteId): Promise<void>;
  };
  notes: {
    create(input: NoteDraft, sourceId?: string): Promise<NoteWithTags>;
    list(options?: RequestOptions): Promise<NoteWithTags[]>;
    get(id: NoteId, options?: RequestOptions): Promise<NoteWithTags | null>;
    resolve(ids: NoteId[], options?: RequestOptions): Promise<NoteResolveResult[]>;
    update(input: UpdateNoteInput): Promise<NoteWithTags>;
    delete(id: NoteId): Promise<void>;
    deleteMany(ids: NoteId[]): Promise<void>;
    archiveMany(ids: NoteId[], archived?: boolean): Promise<NoteId[]>;
    deduplicate(): Promise<{ removedNoteCount: number }>;
    archiveTagged(): Promise<ArchiveTaggedNotesResult>;
    trash(id: NoteId): Promise<void>;
    trashMany(ids: NoteId[]): Promise<void>;
    restore(id: NoteId): Promise<void>;
    restoreMany(ids: NoteId[]): Promise<void>;
    togglePin(id: NoteId): Promise<NoteWithTags>;
    toggleArchive(id: NoteId): Promise<NoteWithTags & { reopenedTodo?: boolean }>;
  };
  tags: {
    list(options?: RequestOptions): Promise<Tag[]>;
    addToNote(noteId: NoteId, tagName: string): Promise<NoteWithTags>;
    removeFromNote(noteId: NoteId, tagName: string): Promise<NoteWithTags>;
    addToNotes(noteIds: NoteId[], tagName: string): Promise<void>;
    removeFromNotes(noteIds: NoteId[], tagName: string): Promise<void>;
    popularSuggestions(noteId: NoteId, limit: number, options?: RequestOptions): Promise<Tag[]>;
    rename(oldName: string, newName: string): Promise<void>;
    updateIcon(tagId: number, icon: string | null): Promise<void>;
    delete(tagId: number): Promise<DeletedTag | null>;
    undelete(tag: DeletedTag): Promise<void>;
  };
  search: {
    notes(query: string, options?: SearchRequestOptions): Promise<SearchResult[]>;
  };
  views: {
    untagged(options?: RequestOptions): Promise<NoteWithTags[]>;
    linked(options?: RequestOptions): Promise<NoteWithTags[]>;
    duplicates(options?: RequestOptions): Promise<NoteWithTags[]>;
    archived(options?: RequestOptions): Promise<NoteWithTags[]>;
    trashed(options?: RequestOptions): Promise<NoteWithTags[]>;
    tag(tagId: number, options?: RequestOptions): Promise<NoteWithTags[]>;
  };
  reminders: {
    list(options?: RequestOptions): Promise<ReminderWithNote[]>;
    summary(options?: RequestOptions): Promise<ReminderSummary>;
    getForNote(noteId: NoteId, options?: RequestOptions): Promise<Reminder | null>;
    set(input: SetReminderInput): Promise<Reminder>;
    delete(noteId: NoteId): Promise<void>;
    acknowledgeDue(): Promise<{ acknowledgedCount: number }>;
  };
  autoTagRules: {
    list(options?: RequestOptions): Promise<AutoTagRule[]>;
    create(input: AutoTagRuleInput): Promise<AutoTagRule>;
    update(input: UpdateAutoTagRuleInput): Promise<AutoTagRule>;
    delete(id: number): Promise<void>;
    run(sourceId?: string): Promise<AutoTagRunResult>;
  };
  settings: {
    get(options?: RequestOptions): Promise<AppSettings>;
    update(input: UpdateAppSettingsInput): Promise<AppSettings>;
  };
  media: {
    store(input: StoreMediaInput): Promise<Media>;
    get(id: string, options?: RequestOptions): Promise<ArrayBuffer | null>;
    delete(id: string): Promise<void>;
    listForNote(noteId: NoteId, options?: RequestOptions): Promise<Media[]>;
  };
  linkMetadata: {
    get(url: string, options?: RequestOptions): Promise<LinkMetadata | null>;
  };
}

async function fetchJson<T>(fetchFn: FetchFn, url: string, init?: RequestInit): Promise<T> {
  const res = await fetchFn(url, init);
  if (!res.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${url}: ${String(res.status)}`);
  }
  return res.json() as Promise<T>;
}

async function fetchNullable<T>(fetchFn: FetchFn, url: string, init?: RequestInit): Promise<T | null> {
  const res = await fetchFn(url, init);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${url}: ${String(res.status)}`);
  return res.json() as Promise<T>;
}

async function fetchVoid(fetchFn: FetchFn, url: string, init?: RequestInit): Promise<void> {
  const res = await fetchFn(url, init);
  if (!res.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${url}: ${String(res.status)}`);
  }
}

function jsonOpts(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function withSignal(options?: RequestOptions): RequestInit | undefined {
  return options?.signal === undefined ? undefined : { signal: options.signal };
}

export function createHttpClient(fetchFn: FetchFn = (...args) => globalThis.fetch(...args)): KeeperClient {
  return {
    todos: {
      list: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/views/todos', withSignal(options)),
      preview: (options) => fetchJson<TodoPreview>(fetchFn, '/api/todos', withSignal(options)),
      update: (id, change) => fetchVoid(fetchFn, `/api/todos/${id}`, jsonOpts('PUT', change)),
    },
    sight: {
      list: (options) => fetchJson<SightNote[]>(fetchFn, '/api/in-sight', withSignal(options)),
      keep: (id, replaceId, autoExpire, restoreExpiry) => fetchVoid(fetchFn, `/api/in-sight/${id}`, jsonOpts('PUT', { replaceId, autoExpire, restoreExpiry })),
      dismiss: (id) => fetchVoid(fetchFn, `/api/in-sight/${id}`, { method: 'DELETE' }),
    },
    notes: {
      create: ({ images = [], ...note }, sourceId) => {
        const headers: Record<string, string> = {};
        if (sourceId !== undefined) headers['x-keeper-source-id'] = sourceId;
        if (images.length === 0) {
          return fetchJson<NoteWithTags>(fetchFn, '/api/notes', {
            ...jsonOpts('POST', note), headers: { ...headers, 'Content-Type': 'application/json' },
          });
        }
        const form = new FormData();
        form.append('note', JSON.stringify(note));
        for (const image of images) form.append('image', image);
        return fetchJson<NoteWithTags>(fetchFn, '/api/notes', { method: 'POST', headers, body: form });
      },
      list: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/notes', withSignal(options)),
      get: (id, options) => fetchNullable<NoteWithTags>(fetchFn, `/api/notes/${id}`, withSignal(options)),
      resolve: (ids, options) => {
        const init = jsonOpts('POST', { ids });
        return fetchJson<NoteResolveResult[]>(fetchFn, '/api/notes/resolve', {
          ...init,
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        });
      },
      async update(input) {
        const url = `/api/notes/${input.id}`;
        const response = await fetchFn(url, jsonOpts('PUT', input));
        if (response.status === 409) {
          const data = await response.json() as { current: NoteWithTags | null };
          throw new RevisionConflict(data.current);
        }
        if (!response.ok) throw new Error(`PUT ${url}: ${String(response.status)}`);
        return response.json() as Promise<NoteWithTags>;
      },
      delete: (id) => fetchVoid(fetchFn, `/api/notes/${id}`, { method: 'DELETE' }),
      deleteMany: (ids) => fetchVoid(fetchFn, '/api/notes/delete', jsonOpts('POST', { ids })),
      archiveMany: (ids, archived) => fetchJson<NoteId[]>(fetchFn, '/api/notes/archive', jsonOpts('POST', { ids, archived })),
      deduplicate: () => fetchJson<{ removedNoteCount: number }>(fetchFn, '/api/notes/deduplicate', { method: 'POST' }),
      archiveTagged: () => fetchJson<ArchiveTaggedNotesResult>(fetchFn, '/api/notes/archive-tagged', { method: 'POST' }),
      trash: (id) => fetchVoid(fetchFn, `/api/notes/${id}/trash`, { method: 'POST' }),
      trashMany: (ids) => fetchVoid(fetchFn, '/api/notes/trash', jsonOpts('POST', { ids })),
      restore: (id) => fetchVoid(fetchFn, `/api/notes/${id}/restore`, { method: 'POST' }),
      restoreMany: (ids) => fetchVoid(fetchFn, '/api/notes/restore', jsonOpts('POST', { ids })),
      togglePin: (id) => fetchJson<NoteWithTags>(fetchFn, `/api/notes/${id}/pin`, { method: 'POST' }),
      toggleArchive: (id) => fetchJson<NoteWithTags>(fetchFn, `/api/notes/${id}/archive`, { method: 'POST' }),
    },
    tags: {
      list: (options) => fetchJson<Tag[]>(fetchFn, '/api/tags', withSignal(options)),
      addToNote: (noteId, tagName) =>
        fetchJson<NoteWithTags>(fetchFn, `/api/notes/${noteId}/tags`, jsonOpts('POST', { name: tagName })),
      removeFromNote: (noteId, tagName) =>
        fetchJson<NoteWithTags>(
          fetchFn,
          `/api/notes/${noteId}/tags/${encodeURIComponent(tagName)}`,
          { method: 'DELETE' },
        ),
      addToNotes: (noteIds, tagName) =>
        fetchVoid(fetchFn, '/api/notes/tags/add', jsonOpts('POST', { noteIds, tagName })),
      removeFromNotes: (noteIds, tagName) =>
        fetchVoid(fetchFn, '/api/notes/tags/remove', jsonOpts('POST', { noteIds, tagName })),
      popularSuggestions: (noteId, limit, options) =>
        fetchJson<Tag[]>(
          fetchFn,
          `/api/tags/popular-suggestions?noteId=${encodeURIComponent(noteId)}&limit=${String(limit)}`,
          withSignal(options),
        ),
      rename: (oldName, newName) =>
        fetchVoid(fetchFn, '/api/tags/rename', jsonOpts('PUT', { oldName, newName })),
      updateIcon: (tagId, icon) =>
        fetchVoid(fetchFn, `/api/tags/${String(tagId)}/icon`, jsonOpts('PUT', { icon })),
      delete: async (tagId) =>
        (await fetchJson<{ deleted: DeletedTag | null }>(fetchFn, `/api/tags/${String(tagId)}`, { method: 'DELETE' })).deleted,
      undelete: (tag) => fetchVoid(fetchFn, '/api/tags/undelete', jsonOpts('POST', tag)),
    },
    search: {
      notes: (query, options) => {
        const params = new URLSearchParams();
        if (options?.trashed === true) params.set('trashed', 'true');
        if (options?.scope !== undefined) params.set('scope', options.scope);
        if (options?.duplicates === true) params.set('duplicates', 'true');
        if (options?.tags !== undefined) params.set('tags', options.tags.join(','));
        if (options?.match !== undefined) params.set('match', options.match);
        if (options?.count !== undefined) params.set('count', options.count);
        if (options?.links === true) params.set('links', 'true');
        return fetchJson<SearchResult[]>(
          fetchFn,
          `/api/search?q=${encodeURIComponent(query)}${params.size === 0 ? '' : '&' + params.toString()}`,
          withSignal(options),
        );
      },
    },
    views: {
      untagged: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/views/untagged', withSignal(options)),
      linked: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/views/links', withSignal(options)),
      duplicates: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/views/duplicates', withSignal(options)),
      archived: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/views/archived', withSignal(options)),
      trashed: (options) => fetchJson<NoteWithTags[]>(fetchFn, '/api/views/trash', withSignal(options)),
      tag: (tagId, options) => fetchJson<NoteWithTags[]>(fetchFn, `/api/views/tag/${String(tagId)}`, withSignal(options)),
    },
    reminders: {
      list: (options) => fetchJson<ReminderWithNote[]>(fetchFn, '/api/reminders', withSignal(options)),
      summary: (options) => fetchJson<ReminderSummary>(fetchFn, '/api/reminders/summary', withSignal(options)),
      getForNote: (noteId, options) =>
        fetchNullable<Reminder>(fetchFn, `/api/notes/${noteId}/reminder`, withSignal(options)),
      set: (input) => fetchJson<Reminder>(
        fetchFn,
        `/api/notes/${input.noteId}/reminder`,
        jsonOpts('PUT', {
          dueAtUtcMs: input.dueAtUtcMs,
          scheduledTimeZone: input.scheduledTimeZone,
          scheduledLocal: input.scheduledLocal,
        }),
      ),
      delete: (noteId) => fetchVoid(fetchFn, `/api/notes/${noteId}/reminder`, { method: 'DELETE' }),
      acknowledgeDue: () => fetchJson<{ acknowledgedCount: number }>(
        fetchFn,
        '/api/reminders/acknowledge',
        { method: 'POST' },
      ),
    },
    autoTagRules: {
      list: (options) => fetchJson<AutoTagRule[]>(fetchFn, '/api/auto-tag-rules', withSignal(options)),
      create: (input) => fetchJson<AutoTagRule>(fetchFn, '/api/auto-tag-rules', jsonOpts('POST', input)),
      update: (input) =>
        fetchJson<AutoTagRule>(fetchFn, `/api/auto-tag-rules/${String(input.id)}`, jsonOpts('PUT', input)),
      delete: (id) => fetchVoid(fetchFn, `/api/auto-tag-rules/${String(id)}`, { method: 'DELETE' }),
      run: (sourceId) => fetchJson<AutoTagRunResult>(fetchFn, '/api/auto-tag-rules/run', {
        method: 'POST',
        ...(sourceId === undefined ? {} : { headers: { 'x-keeper-source-id': sourceId } }),
      }),
    },
    settings: {
      get: (options) => fetchJson<AppSettings>(fetchFn, '/api/settings', withSignal(options)),
      update: (input) => fetchJson<AppSettings>(fetchFn, '/api/settings', jsonOpts('PUT', input)),
    },
    media: {
      async store(input) {
        const form = new FormData();
        form.append('noteId', input.noteId);
        form.append('mimeType', input.mimeType);
        form.append('file', new Blob([input.data], { type: input.mimeType }));
        return fetchJson<Media>(fetchFn, '/api/media', { method: 'POST', body: form });
      },
      async get(id, options) {
        const res = await fetchFn(`/api/media/${id}`, withSignal(options));
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`GET /api/media/${id}: ${String(res.status)}`);
        return res.arrayBuffer();
      },
      delete: (id) => fetchVoid(fetchFn, `/api/media/${id}`, { method: 'DELETE' }),
      listForNote: (noteId, options) =>
        fetchJson<Media[]>(fetchFn, `/api/notes/${noteId}/media`, withSignal(options)),
    },
    linkMetadata: {
      get: (url, options) =>
        fetchNullable<LinkMetadata>(fetchFn, `/api/link-metadata?url=${encodeURIComponent(url)}`, withSignal(options)),
    },
  };
}
