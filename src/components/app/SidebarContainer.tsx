import { Sidebar, type FilterType } from '../Sidebar.tsx';
import { useAttempt } from '../../hooks/useAttempt.ts';
import { useKeeperRouteState } from '../../hooks/useKeeperRouteState.ts';
import { useReminderSummary, useTagMutations, useTags } from '../../hooks/useKeeperQuery.ts';

interface SidebarContainerProps {
  advancedModeEnabled: boolean;
  clearSelectedNotes: () => void;
  isMobile: boolean;
  onOpenSettings: () => void;
  onSidebarClose: () => void;
  sidebarOpen: boolean;
}

export function SidebarContainer({
  advancedModeEnabled,
  clearSelectedNotes,
  isMobile,
  onOpenSettings,
  onSidebarClose,
  sidebarOpen,
}: SidebarContainerProps) {
  const attempt = useAttempt();
  const { data: allTags } = useTags();
  const { deleteTag, renameTag, updateTagIcon } = useTagMutations();
  const { data: reminderSummary = { unreadCount: 0 } } = useReminderSummary();
  const { activeFilter, filters, navigateToFilter } = useKeeperRouteState();
  const sidebarFilter: FilterType = filters.scope === 'trash' || filters.scope === 'archive'
    ? { type: filters.scope }
    : activeFilter;

  return (
    <Sidebar
      tags={allTags}
      activeFilter={sidebarFilter}
      advancedModeEnabled={advancedModeEnabled}
      unreadReminderCount={reminderSummary.unreadCount}
      onFilterChange={(filter) => {
        navigateToFilter(filter, filter.type === 'todos');
        clearSelectedNotes();
        if (isMobile) onSidebarClose();
      }}
      onRenameTag={(old, new_) => {
        const renamedActiveTag = activeFilter.type === 'tag' && activeFilter.tagName === old;
        attempt(renameTag(old, new_).then(() => {
          if (renamedActiveTag) {
            navigateToFilter({ type: 'tag', tagId: activeFilter.tagId, tagName: new_ });
          }
        }));
      }}
      onDeleteTag={(id) => {
        if (activeFilter.type === 'tag' && activeFilter.tagId === id) {
          navigateToFilter({ type: 'all' });
        }
        attempt(deleteTag(id));
      }}
      onUpdateTagIcon={(id, icon) => {
        attempt(updateTagIcon(id, icon));
      }}
      onOpenSettings={() => {
        onOpenSettings();
        if (isMobile) onSidebarClose();
      }}
      isOpen={sidebarOpen}
    />
  );
}
