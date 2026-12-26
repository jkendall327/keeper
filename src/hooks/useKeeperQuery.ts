import { useEffect, useState } from 'react';
import {
  hashKey,
  queryOptions,
  replaceEqualDeep,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { useKeeperServices } from '../services.ts';
import type { KeeperClient, NoteDraft } from '../db/db-client.ts';
import type {
  AppSettings,
  AutoTagRuleInput,
  NoteId,
  NoteWithTags,
  Reminder,
  ReminderWithNote,
  SearchFilters,
  SetReminderInput,
  UpdateAppSettingsInput,
  UpdateAutoTagRuleInput,
  UpdateNoteInput,
} from '../db/types.ts';
import type { BackupNotice, SystemStatus } from '../system-status.ts';
import type { FilterType } from '../components/Sidebar.tsx';
import { filterLocalNotes, hasFilters } from '../search-filters.ts';
import { keeperKeys } from './keeper-keys.ts';
import { canPatchNoteTags, patchCachedNoteTags, type TagChange } from './note-tag-cache.ts';

export { keeperKeys } from './keeper-keys.ts';

// randomUUID is unavailable on plain HTTP. The stream only needs a unique tab ID.
const eventSourceId = crypto.getRandomValues(new Uint32Array(4)).join('-');

const CLOSED_EVENT_SOURCE = 2;
const REOPEN_EVENTS_MS = 5000;

const EMPTY_NOTES: NoteWithTags[] = [];

// The default structural sharing matches array items by index, so inserting or
// moving one note would give every later note a new object and redraw its card.
// Match notes by ID instead.
export function shareNotesById(oldData: unknown, newData: unknown): unknown {
  if (!Array.isArray(oldData) || !Array.isArray(newData)) return replaceEqualDeep(oldData, newData);
  const oldNotes = oldData as NoteWithTags[];
  const previousById = new Map(oldNotes.map((note) => [note.id, note]));
  const notes = (newData as NoteWithTags[]).map((note) => replaceEqualDeep(previousById.get(note.id), note));
  const unchanged = notes.length === oldNotes.length && notes.every((note, index) => note === oldNotes[index]);
  return unchanged ? oldData : notes;
}

function listOptions(client: KeeperClient, todos = false) {
  return queryOptions({
    queryKey: todos ? keeperKeys.view('todos') : keeperKeys.inbox,
    queryFn: ({ signal }) => (todos ? client.todos : client.notes).list({ signal: startupSignal(signal) }),
    structuralSharing: shareNotesById,
  });
}

function tagsOptions(client: KeeperClient) {
  return queryOptions({
    queryKey: keeperKeys.tags,
    queryFn: ({ signal }) => client.tags.list({ signal: startupSignal(signal) }),
  });
}

function settingsOptions(client: KeeperClient) {
  return queryOptions({
    queryKey: keeperKeys.settings,
    queryFn: ({ signal }) => client.settings.get({ signal: startupSignal(signal) }),
  });
}

// A sleeping host or disconnected VPN can leave a connection pending for minutes.
function startupSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
}

export function useKeeperStartup() {
  const { client } = useKeeperServices();
  // Start prerequisites together and explicitly render the loading state. Using
  // Suspense here also adds React's fallback-reveal throttle to fast responses.
  const results = useQueries({
    queries: [tagsOptions(client), settingsOptions(client), listOptions(client)],
  });
  const missing = results.filter(result => result.data === undefined);
  return {
    ready: missing.length === 0,
    unavailable: missing.some(result => result.isPaused || result.isError && !result.isFetching),
    retry: () => {
      for (const result of missing) void result.refetch();
    },
  };
}

export function useInboxNotes() {
  const { client } = useKeeperServices();
  return useSuspenseQuery(listOptions(client));
}

export function useBackupNotice() {
  const { apiFetch } = useKeeperServices();
  return useQuery({
    queryKey: ['backupNotice'],
    staleTime: 60_000,
    refetchInterval: 3600_000,
    queryFn: async ({ signal }) => {
      const response = await apiFetch('/api/backup/status', { signal });
      if (!response.ok) throw new Error('Unable to check backups');
      return response.json() as Promise<BackupNotice>;
    },
  });
}

export function useSystemStatus() {
  const { apiFetch } = useKeeperServices();
  return useQuery({
    queryKey: keeperKeys.systemStatus,
    queryFn: async ({ signal }) => {
      const response = await apiFetch('/api/status', { signal });
      if (!response.ok) throw new Error(`GET /api/status: ${String(response.status)}`);
      return response.json() as Promise<SystemStatus>;
    },
  });
}

export function useTags() {
  const { client } = useKeeperServices();
  return useSuspenseQuery(tagsOptions(client));
}

function isTextSearch(key: readonly unknown[], filters: SearchFilters | undefined) {
  if (filters === undefined) return key[1] === 'search';
  return key[1] === 'filtered' && key[2] !== '' && hashKey([key[3]]) === hashKey([filters]);
}

export function useDisplayedNotes(
  activeFilter: FilterType,
  searchQuery: string,
  filters: SearchFilters,
  reminderEntries: ReminderWithNote[],
) {
  const { client } = useKeeperServices();
  const trimmedSearchQuery = searchQuery.trim();
  // Wait for the initial list before the modal host resolves a /todos#id link.
  const listQuery = useSuspenseQuery(listOptions(client, activeFilter.type === 'todos'));
  // Inbox is already loaded. Only ask for a new result set when we need
  // full-text ranking, other collections or duplicate membership.
  const local = activeFilter.type === 'todos' || activeFilter.type === 'reminders' ||
    (filters.scope === 'inbox' && trimmedSearchQuery === '');
  const filtered = hasFilters(filters);
  const searching = trimmedSearchQuery !== '' || filtered;
  const viewQuery = useQuery({
    queryKey: local ? keeperKeys.view('duplicates')
      : filtered ? keeperKeys.filteredSearch(trimmedSearchQuery, filters)
      : keeperKeys.search(trimmedSearchQuery),
    queryFn: ({ signal }) => local
      ? client.views.duplicates({ signal })
      : client.search.notes(trimmedSearchQuery, { ...filters, signal }),
    enabled: local ? filters.duplicates === true : searching && activeFilter.type !== 'chat',
    // Keep the last text results while the next query loads. A different set of
    // filters is a different collection, so never show that under the new one.
    placeholderData: (previous, previousQuery) => !local && trimmedSearchQuery !== '' &&
      previousQuery !== undefined && isTextSearch(previousQuery.queryKey, filtered ? filters : undefined) ? previous : undefined,
    structuralSharing: shareNotesById,
  });

  if (local) {
    const notes = activeFilter.type === 'reminders' ? reminderEntries.map(entry => entry.note) : listQuery.data;
    const matches = filterLocalNotes(notes, trimmedSearchQuery, filters);
    if (filters.duplicates !== true) return { notes: matches, loaded: true };
    const duplicateIds = new Set(viewQuery.data?.map(note => note.id));
    return { notes: matches.filter(note => duplicateIds.has(note.id)), loaded: viewQuery.data !== undefined };
  }
  if (activeFilter.type === 'chat') return { notes: EMPTY_NOTES, loaded: true };
  if (!searching) return { notes: listQuery.data, loaded: true };
  return { notes: viewQuery.data ?? EMPTY_NOTES, loaded: viewQuery.data !== undefined };
}

export function useReminders() {
  const { client } = useKeeperServices();
  return useQuery({
    queryKey: keeperKeys.reminderList,
    queryFn: ({ signal }) => client.reminders.list({ signal }),
    placeholderData: [],
  });
}

export function useReminderSummary() {
  const { client } = useKeeperServices();
  return useQuery({
    queryKey: keeperKeys.reminderSummary,
    queryFn: ({ signal }) => client.reminders.summary({ signal }),
    placeholderData: { unreadCount: 0 },
  });
}

export function useReminder(noteId: NoteId, placeholder: Reminder | null = null) {
  const { client } = useKeeperServices();
  return useQuery({
    queryKey: keeperKeys.reminder(noteId),
    queryFn: ({ signal }) => client.reminders.getForNote(noteId, { signal }),
    placeholderData: placeholder,
  });
}

export function useReminderMutations() {
  const { client } = useKeeperServices();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: keeperKeys.reminders });
  const setReminder = useMutation({
    mutationFn: (input: SetReminderInput) => client.reminders.set(input),
    onSuccess: (reminder) => {
      queryClient.setQueryData(keeperKeys.reminder(reminder.note_id), reminder);
      return invalidate();
    },
  });
  const deleteReminder = useMutation({
    mutationFn: (noteId: NoteId) => client.reminders.delete(noteId),
    onSuccess: (_result, noteId) => {
      queryClient.setQueryData(keeperKeys.reminder(noteId), null);
      return invalidate();
    },
  });
  const acknowledgeDue = useMutation({
    mutationFn: () => client.reminders.acknowledgeDue(),
    onSuccess: invalidate,
  });

  return {
    setReminder: setReminder.mutateAsync,
    deleteReminder: deleteReminder.mutateAsync,
    acknowledgeDue: acknowledgeDue.mutateAsync,
  };
}

export function useAppSettings() {
  const { client } = useKeeperServices();
  const { data } = useSuspenseQuery(settingsOptions(client));

  return data;
}

export function usePopularTagSuggestions(noteId: NoteId) {
  const { client } = useKeeperServices();
  const settings = useAppSettings();
  const enabled = settings.popularTagSuggestionsEnabled;
  const limit = settings.popularTagSuggestionLimit;

  return useQuery({
    queryKey: keeperKeys.popularTagSuggestions(noteId, limit),
    queryFn: ({ signal }) => client.tags.popularSuggestions(noteId, limit, { signal }),
    enabled,
    placeholderData: [],
  });
}

export function useExtensionEvents() {
  const queryClient = useQueryClient();
  const [extensionNoteCreatedCount, setExtensionNoteCreatedCount] = useState(0);

  useEffect(() => {
    const invalidateExternalData = () => {
      void queryClient.invalidateQueries({ queryKey: keeperKeys.notes });
      void queryClient.invalidateQueries({ queryKey: keeperKeys.tags });
      void queryClient.invalidateQueries({ queryKey: keeperKeys.autoTagRules });
      void queryClient.invalidateQueries({ queryKey: keeperKeys.settings });
      void queryClient.invalidateQueries({ queryKey: keeperKeys.reminders });
    };

    const invalidateReminders = () => {
      void queryClient.invalidateQueries({ queryKey: keeperKeys.reminders });
    };

    // A phone can miss updates while suspended, even within the query stale time.
    let disconnected = false;
    let reopenTimer: number | undefined;
    const connect = () => {
      const events = new EventSource(`/api/events?sourceId=${eventSourceId}`);
      events.addEventListener('error', () => {
        disconnected = true;
        // Browsers retry dropped connections, but give up for good after an HTTP
        // error such as a proxy's 502 while Keeper restarts.
        if (events.readyState === CLOSED_EVENT_SOURCE) {
          reopenTimer = window.setTimeout(() => { current = connect(); }, REOPEN_EVENTS_MS);
        }
      });
      events.addEventListener('open', () => {
        if (disconnected) invalidateExternalData();
        else invalidateReminders();
        disconnected = false;
      });
      events.addEventListener('refresh', invalidateExternalData);
      events.addEventListener('sight-changed', () => {
        void queryClient.invalidateQueries({ queryKey: keeperKeys.sight });
      });
      events.addEventListener('reminders-due', invalidateReminders);
      events.addEventListener('reminders-changed', invalidateReminders);
      events.addEventListener('extension-note-created', () => {
        setExtensionNoteCreatedCount((count) => count + 1);
        invalidateExternalData();
      });
      return events;
    };
    let current = connect();
    return () => {
      window.clearTimeout(reopenTimer);
      current.close();
    };
  }, [queryClient]);

  return extensionNoteCreatedCount;
}

// Insert at the start of the matching pin group without refetching the whole inbox.
async function insertCreatedNoteIntoInbox(queryClient: QueryClient, note: NoteWithTags) {
  const inbox = queryClient.getQueryState(keeperKeys.inbox);
  const needsRefresh = inbox?.isInvalidated === true || inbox?.fetchStatus === 'fetching';
  // An older response must not drop the new note.
  await queryClient.cancelQueries({ queryKey: keeperKeys.inbox, exact: true });
  queryClient.setQueryData<NoteWithTags[]>(keeperKeys.inbox, (notes) => {
    if (notes === undefined || notes.some((existing) => existing.id === note.id)) return notes;
    const firstUnpinned = note.pinned ? 0 : notes.findIndex((existing) => !existing.pinned);
    const index = firstUnpinned === -1 ? notes.length : firstUnpinned;
    return [...notes.slice(0, index), note, ...notes.slice(index)];
  });
  if (needsRefresh) await queryClient.invalidateQueries({ queryKey: keeperKeys.inbox, exact: true });
}

interface CleanupOptions {
  autoTag: boolean;
  archiveTagged: boolean;
}

// Kept outside the hook: React Compiler cannot optimize a function containing
// try/finally, and skipping useNoteMutations would make every card's commands change.
async function runCleanupRequests(
  client: KeeperClient,
  { autoTag, archiveTagged }: CleanupOptions,
  refresh: { notesAndTags: () => Promise<void>; notes: () => Promise<void> },
) {
  let matchedNoteCount = 0;
  let archivedNoteCount = 0;
  let appliedTagCount = 0;
  let failed = false;
  try {
    if (autoTag) {
      const result = await client.autoTagRules.run(eventSourceId);
      matchedNoteCount = result.matchedNoteCount;
      archivedNoteCount = result.archivedNoteCount;
      appliedTagCount = result.appliedTagCount;
    }
    if (archiveTagged) {
      archivedNoteCount += (await client.notes.archiveTagged()).archivedNoteCount;
    }
    return { matchedNoteCount, archivedNoteCount };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    // Refresh once, including partial success or an uncertain server result.
    if (failed || appliedTagCount > 0) await refresh.notesAndTags();
    else if (archivedNoteCount > 0) await refresh.notes();
  }
}

export function useNoteMutations() {
  const { client } = useKeeperServices();
  const queryClient = useQueryClient();
  const invalidateNotes = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keeperKeys.notes }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.reminders }),
    ]);
  };
  const invalidateNotesAndTags = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keeperKeys.notes }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.tags }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.reminders }),
    ]);
  };

  const createNote = useMutation({
    networkMode: 'always',
    mutationFn: (input: NoteDraft) => client.notes.create(input, eventSourceId),
    onSuccess: async (note) => {
      queryClient.setQueryData<NoteWithTags>(keeperKeys.note(note.id), note);
      await insertCreatedNoteIntoInbox(queryClient, note);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: keeperKeys.notes,
          predicate: (query) => query.queryKey[1] !== 'inbox' && query.queryKey[1] !== 'detail',
        }),
        queryClient.invalidateQueries({ queryKey: keeperKeys.tags }),
      ]);
    },
  });
  const updateNote = useMutation({
    mutationFn: (input: UpdateNoteInput) => client.notes.update(input),
    onSuccess: async (note) => {
      queryClient.setQueryData<NoteWithTags>(keeperKeys.note(note.id), note);
      await invalidateNotes();
    },
  });
  const deleteNote = useMutation({ mutationFn: (id: NoteId) => client.notes.delete(id), onSuccess: invalidateNotes });
  const deleteNotes = useMutation({ mutationFn: (ids: NoteId[]) => client.notes.deleteMany(ids), onSuccess: invalidateNotes });
  const archiveNotes = useMutation({ mutationFn: async (ids: NoteId[]) => { await client.notes.archiveMany(ids); }, onSuccess: invalidateNotes });
  const deduplicateNotes = useMutation({ mutationFn: () => client.notes.deduplicate(), onSuccess: invalidateNotesAndTags });
  const archiveTaggedNotes = useMutation({
    mutationFn: () => client.notes.archiveTagged(),
    onSuccess: (result) => result.archivedNoteCount > 0 ? invalidateNotes() : undefined,
  });
  const trashNote = useMutation({ mutationFn: (id: NoteId) => client.notes.trash(id), onSuccess: invalidateNotes });
  const trashNotes = useMutation({ mutationFn: (ids: NoteId[]) => client.notes.trashMany(ids), onSuccess: invalidateNotes });
  const restoreNote = useMutation({ mutationFn: (id: NoteId) => client.notes.restore(id), onSuccess: invalidateNotes });
  const restoreNotes = useMutation({ mutationFn: (ids: NoteId[]) => client.notes.restoreMany(ids), onSuccess: invalidateNotes });
  const togglePinNote = useMutation({ mutationFn: (id: NoteId) => client.notes.togglePin(id), onSuccess: invalidateNotes });
  const toggleArchiveNote = useMutation({ mutationFn: (id: NoteId) => client.notes.toggleArchive(id), onSuccess: invalidateNotes });
  const finishTagChange = async (noteIds: NoteId[], change: TagChange, tagsAlreadyFetched = false) => {
    await patchCachedNoteTags(queryClient, noteIds, change);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: keeperKeys.notes,
        predicate: (query) => !canPatchNoteTags(query.queryKey),
      }),
      queryClient.invalidateQueries({
        queryKey: keeperKeys.tags,
        predicate: (query) => !tagsAlreadyFetched || query.queryKey.length > 1,
      }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.reminders }),
    ]);
  };
  const addTag = useMutation({
    // Keep cache patches in the same order as label writes, even across cards.
    scope: { id: 'note-tags' },
    mutationFn: ({ noteId, tagName }: { noteId: NoteId; tagName: string }) => client.tags.addToNote(noteId, tagName),
    onSuccess: (note, { noteId, tagName }) => {
      const tag = note.tags.find((candidate) => candidate.name === tagName);
      return tag === undefined ? invalidateNotesAndTags() : finishTagChange([noteId], { add: tag });
    },
  });
  const removeTag = useMutation({
    scope: { id: 'note-tags' },
    mutationFn: ({ noteId, tagName }: { noteId: NoteId; tagName: string }) => client.tags.removeFromNote(noteId, tagName),
    onSuccess: (_note, { noteId, tagName }) => finishTagChange([noteId], { remove: tagName }),
  });
  const addTagToNotes = useMutation({
    scope: { id: 'note-tags' },
    mutationFn: ({ noteIds, tagName }: { noteIds: NoteId[]; tagName: string }) => client.tags.addToNotes(noteIds, tagName),
    onSuccess: async (_result, { noteIds, tagName }) => {
      // Bulk writes return no notes. Fetch the small label catalog once to obtain
      // the canonical ID, including when this operation created a new label.
      const tags = await queryClient.fetchQuery({
        queryKey: keeperKeys.tags,
        queryFn: ({ signal }) => client.tags.list({ signal }),
        staleTime: 0,
      });
      const tag = tags.find((candidate) => candidate.name === tagName);
      if (tag === undefined) return invalidateNotesAndTags();
      await finishTagChange(noteIds, { add: tag }, true);
    },
  });
  const removeTagFromNotes = useMutation({
    scope: { id: 'note-tags' },
    mutationFn: ({ noteIds, tagName }: { noteIds: NoteId[]; tagName: string }) => client.tags.removeFromNotes(noteIds, tagName),
    onSuccess: (_result, { noteIds, tagName }) => finishTagChange(noteIds, { remove: tagName }),
  });
  const runCleanup = useMutation({
    mutationFn: (options: CleanupOptions) => runCleanupRequests(client, options, {
      notesAndTags: invalidateNotesAndTags,
      notes: invalidateNotes,
    }),
  });

  // Wrap the stable mutate functions rather than the mutation results, which are
  // new objects on every render and would make every card's commands change.
  const addTagAsync = addTag.mutateAsync;
  const removeTagAsync = removeTag.mutateAsync;
  const addTagToNotesAsync = addTagToNotes.mutateAsync;
  const removeTagFromNotesAsync = removeTagFromNotes.mutateAsync;

  return {
    createNote: createNote.mutateAsync,
    updateNote: updateNote.mutateAsync,
    deleteNote: deleteNote.mutateAsync,
    deleteNotes: deleteNotes.mutateAsync,
    archiveNotes: archiveNotes.mutateAsync,
    deduplicateNotes: deduplicateNotes.mutateAsync,
    deduplicating: deduplicateNotes.isPending,
    archiveTaggedNotes: archiveTaggedNotes.mutateAsync,
    trashNote: trashNote.mutateAsync,
    trashNotes: trashNotes.mutateAsync,
    restoreNote: restoreNote.mutateAsync,
    restoreNotes: restoreNotes.mutateAsync,
    togglePinNote: togglePinNote.mutateAsync,
    toggleArchiveNote: toggleArchiveNote.mutateAsync,
    addTag: (noteId: NoteId, tagName: string) => addTagAsync({ noteId, tagName }),
    removeTag: (noteId: NoteId, tagName: string) => removeTagAsync({ noteId, tagName }),
    addTagToNotes: (noteIds: NoteId[], tagName: string) => addTagToNotesAsync({ noteIds, tagName }),
    removeTagFromNotes: (noteIds: NoteId[], tagName: string) => removeTagFromNotesAsync({ noteIds, tagName }),
    runCleanup: runCleanup.mutateAsync,
    cleaningUp: runCleanup.isPending,
  };
}

export function useTagMutations() {
  const { client } = useKeeperServices();
  const queryClient = useQueryClient();
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keeperKeys.notes }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.tags }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.autoTagRules }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.reminders }),
    ]);
  };

  const renameTag = useMutation({
    mutationFn: ({ oldName, newName }: { oldName: string; newName: string }) => client.tags.rename(oldName, newName),
    onSuccess: invalidate,
  });
  const updateTagIcon = useMutation({
    mutationFn: ({ tagId, icon }: { tagId: number; icon: string | null }) => client.tags.updateIcon(tagId, icon),
    onSuccess: invalidate,
  });
  const deleteTag = useMutation({
    mutationFn: (tagId: number) => client.tags.delete(tagId),
    onSuccess: invalidate,
  });

  return {
    renameTag: (oldName: string, newName: string) => renameTag.mutateAsync({ oldName, newName }),
    updateTagIcon: (tagId: number, icon: string | null) => updateTagIcon.mutateAsync({ tagId, icon }),
    deleteTag: deleteTag.mutateAsync,
  };
}

export function useAutoTagRules() {
  const { client } = useKeeperServices();
  return useQuery({
    queryKey: keeperKeys.autoTagRules,
    queryFn: ({ signal }) => client.autoTagRules.list({ signal }),
    placeholderData: [],
  });
}

export function useAutoTagRuleMutations() {
  const { client } = useKeeperServices();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: keeperKeys.autoTagRules });
  const createRule = useMutation({ mutationFn: (input: AutoTagRuleInput) => client.autoTagRules.create(input), onSuccess: invalidate });
  const updateRule = useMutation({ mutationFn: (input: UpdateAutoTagRuleInput) => client.autoTagRules.update(input), onSuccess: invalidate });
  const deleteRule = useMutation({ mutationFn: (id: number) => client.autoTagRules.delete(id), onSuccess: invalidate });

  return {
    createRule: createRule.mutateAsync,
    updateRule: updateRule.mutateAsync,
    deleteRule: deleteRule.mutateAsync,
  };
}

export function useUpdateAppSettings() {
  const { client } = useKeeperServices();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (input: UpdateAppSettingsInput) => client.settings.update(input),
    onSuccess: (settings: AppSettings) => {
      queryClient.setQueryData(keeperKeys.settings, settings);
    },
  });
  return mutation.mutateAsync;
}

export function useRefreshKeeperData() {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keeperKeys.notes }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.tags }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.autoTagRules }),
      queryClient.invalidateQueries({ queryKey: keeperKeys.reminders }),
    ]);
  };
}
