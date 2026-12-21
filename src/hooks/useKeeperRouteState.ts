import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router';
import { TODO_TAG, type SearchFilters } from '../db/types.ts';
import type { FilterType } from '../components/Sidebar.tsx';
import { hasFilters, validateSearch } from '../search-filters.ts';
import { useTags } from './useKeeperQuery.ts';

export function useKeeperRouteState() {
  const navigate = useNavigate();
  const { data: allTags } = useTags();
  const routeMatch = useRouterState({
    select: (state) => state.matches[state.matches.length - 1],
  });
  const activeFilter = filterFromRouteMatch(routeMatch, allTags);
  const params = useSearch({ strict: false });
  const { q: searchQuery = '', ...filters } = validateSearch({ ...params });

  // Sidebar views supply the first condition. Keep that condition in the path
  // until its chip is removed, so tag-view capture and bookmarks still work.
  if (filters.tags !== undefined) {
    const known = new Set(allTags.map(tag => tag.id));
    filters.tags = filters.tags.filter(id => known.has(id));
  }
  if (activeFilter.type === 'tag' && activeFilter.tagId !== null) {
    filters.tags = [...new Set([activeFilter.tagId, ...(filters.tags ?? [])])];
    if (filters.count === 'none') delete filters.count;
  }
  if (activeFilter.type === 'links') filters.links = true;
  if (activeFilter.type === 'archive' || activeFilter.type === 'trash') filters.scope = activeFilter.type;
  if (activeFilter.type === 'duplicates') filters.duplicates = true;
  if (activeFilter.type === 'untagged') {
    filters.count = 'none';
    delete filters.tags;
    delete filters.match;
  }
  const searching = searchQuery.trim() !== '' || hasFilters(filters);
  const searchNavigationKey = useRouterState({
    select: (state) => state.location.state.__TSR_key,
  });

  const navigateToFilter = (filter: FilterType, clearSearch = false) => {
    const search = clearSearch || searchQuery === '' ? {} : { q: searchQuery };
    if (filter.type === 'tag' && filter.tagName.toUpperCase() === TODO_TAG) filter = { type: 'todos' };
    if (filter.type === 'tag') {
      void navigate({
        to: '/tag/$tagName',
        params: { tagName: filter.tagName },
        search,
      });
      return;
    }

    void navigate({
      to: filterToPath(filter),
      search,
    });
  };

  const setSearchQuery = (query: string) => {
    return navigate({
      to: '.',
      search: (previousSearch) => validateSearch({ ...previousSearch, q: query }),
      replace: true,
    });
  };

  const setFilters = (next: SearchFilters) => {
    const params = { ...next, q: searchQuery };
    let leaveView = false;
    if (activeFilter.type === 'tag' && activeFilter.tagId !== null) {
      leaveView = next.tags?.includes(activeFilter.tagId) !== true;
      params.tags = next.tags?.filter(id => id !== activeFilter.tagId) ?? [];
    } else if (activeFilter.type === 'links') {
      leaveView = next.links !== true;
      delete params.links;
    } else if (activeFilter.type === 'untagged') {
      leaveView = next.count !== 'none';
      if (!leaveView) delete params.count;
    } else if (activeFilter.type === 'archive' || activeFilter.type === 'trash') {
      leaveView = next.scope !== activeFilter.type;
      if (!leaveView) delete params.scope;
    } else if (activeFilter.type === 'duplicates') {
      leaveView = next.duplicates !== true;
      delete params.duplicates;
    }
    return navigate({ to: leaveView ? '/inbox' : '.', search: validateSearch(params), replace: true });
  };

  return {
    activeFilter,
    isTrashView: filters.scope === 'trash',
    filters,
    searching,
    setFilters,
    searchQuery,
    searchNavigationKey,
    navigateToFilter,
    setSearchQuery,
  };
}

interface KeeperRouteMatch {
  fullPath: string;
  params: Record<string, unknown>;
}

function filterFromRouteMatch(match: KeeperRouteMatch | undefined, allTags: { id: number; name: string }[]): FilterType {
  switch (match?.fullPath) {
    case '/archive':
      return { type: 'archive' };
    case '/chat':
      return { type: 'chat' };
    case '/links':
      return { type: 'links' };
    case '/todos':
      return { type: 'todos' };
    case '/reminders':
      return { type: 'reminders' };
    case '/duplicates':
      return { type: 'duplicates' };
    case '/trash':
      return { type: 'trash' };
    case '/untagged':
      return { type: 'untagged' };
    case '/tag/$tagName': {
      const tagName = routeStringParam(match, 'tagName');
      if (tagName.toUpperCase() === TODO_TAG) return { type: 'todos' };
      const tag = allTags.find((candidate) => candidate.name === tagName);
      return { type: 'tag', tagId: tag?.id ?? null, tagName };
    }
    case '/inbox':
    default:
      return { type: 'all' };
  }
}

function routeStringParam(match: KeeperRouteMatch, name: string): string {
  const value = match.params[name];
  if (typeof value !== 'string') {
    throw new Error(`Route param ${name} was not parsed as a string`);
  }
  return value;
}

function filterToPath(filter: Exclude<FilterType, { type: 'tag' }>) {
  switch (filter.type) {
    case 'all':
      return '/inbox';
    case 'archive':
      return '/archive';
    case 'chat':
      return '/chat';
    case 'links':
      return '/links';
    case 'todos':
      return '/todos';
    case 'reminders':
      return '/reminders';
    case 'duplicates':
      return '/duplicates';
    case 'trash':
      return '/trash';
    case 'untagged':
      return '/untagged';
  }
}
