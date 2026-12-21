import type { NoteId, SearchOptions } from '../db/types.ts';

export const keeperKeys = {
  notes: ['notes'] as const,
  todos: ['notes', 'todos'] as const,
  sight: ['notes', 'sight'] as const,
  inbox: ['notes', 'inbox'] as const,
  note: (id: NoteId) => ['notes', 'detail', id] as const,
  view: (name: string) => ['notes', 'view', name] as const,
  search: (query: string, trashed = false) => ['notes', 'search', trashed ? 'trash' : 'active', query] as const,
  // Unlike plain text results, these can gain or lose notes when labels change.
  filteredSearch: (query: string, options: SearchOptions) => ['notes', 'filtered', query, options] as const,
  tags: ['tags'] as const,
  popularTagSuggestions: (noteId: NoteId, limit: number) => ['tags', 'popularSuggestions', noteId, limit] as const,
  settings: ['settings'] as const,
  systemStatus: ['systemStatus'] as const,
  autoTagRules: ['autoTagRules'] as const,
  mediaForNote: (noteId: NoteId) => ['media', 'note', noteId] as const,
  reminders: ['reminders'] as const,
  reminderList: ['reminders', 'list'] as const,
  reminderSummary: ['reminders', 'summary'] as const,
  reminder: (noteId: NoteId) => ['reminders', 'note', noteId] as const,
};
