import type { NoteWithTags, SearchFilters, Tag } from './db/types.ts';

export interface KeeperSearch extends SearchFilters {
  q?: string;
}

// Keep only active conditions in the URL. Tag IDs survive renaming and distinguish
// tags with the same spelling apart from case.
export function validateSearch(search: Record<string, unknown>): KeeperSearch {
  const result: KeeperSearch = {};
  if (typeof search['q'] === 'string' && search['q'] !== '') result.q = search['q'];
  if (search['links'] === true) result.links = true;
  const scope = search['scope'];
  if (scope === 'inbox' || scope === 'archive' || scope === 'trash') result.scope = scope;
  if (search['duplicates'] === true) result.duplicates = true;
  if (search['count'] === 'none' || search['count'] === 'multiple') result.count = search['count'];
  if (result.count !== 'none') {
    if (search['match'] === 'any') result.match = 'any';
    if (Array.isArray(search['tags'])) {
      const ids = search['tags'].filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
      if (ids.length > 0) result.tags = [...new Set(ids)];
    }
  }
  return result;
}

export function hasFilters(filters: SearchFilters) {
  return (filters.tags?.length ?? 0) > 0 || filters.count !== undefined || filters.links === true ||
    filters.scope !== undefined || filters.duplicates === true;
}

export function toggleTag(filters: SearchFilters, tag: Tag): SearchFilters {
  const ids = filters.tags ?? [];
  const tags = ids.includes(tag.id) ? ids.filter(id => id !== tag.id) : [...ids, tag.id];
  return validateSearch({ ...filters, tags, count: filters.count === 'none' ? undefined : filters.count });
}

// TODOs and reminders have their own ordering and substring search. Filter those
// already-loaded lists in one pass over their tags.
export function filterLocalNotes(notes: NoteWithTags[], text: string, filters: SearchFilters) {
  if (text === '' && !hasFilters(filters)) return notes;
  const selected = new Set(filters.tags);
  const query = text.toLocaleLowerCase();
  return notes.filter(note => {
    if (filters.scope === 'trash' || (filters.scope === 'archive' && !note.archived) ||
        (filters.scope === 'inbox' && note.archived)) return false;
    if (filters.links === true && !note.has_links) return false;
    if (filters.count === 'none' && note.tags.length > 0) return false;
    if (filters.count === 'multiple' && note.tags.length < 2) return false;
    if (selected.size > 0) {
      let matches = 0;
      for (const tag of note.tags) if (selected.has(tag.id)) matches++;
      if (filters.match === 'any' ? matches === 0 : matches < selected.size) return false;
    }
    return query === '' || `${note.title}\n${note.body}`.toLocaleLowerCase().includes(query);
  });
}
