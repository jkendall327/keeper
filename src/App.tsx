import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Navigate,
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import styles from './App.module.css';
import {
  useAppSettings,
  useBackupNotice,
  useDisplayedNotes,
  useExtensionEvents,
  useKeeperStartup,
  useNoteMutations,
  useReminderMutations,
  useReminders,
} from './hooks/useKeeperQuery.ts';
import { useBulkNoteActions } from './hooks/useBulkNoteActions.ts';
import { useExtensionBadge } from './hooks/useExtensionBadge.ts';
import { useSidebarSwipe } from './hooks/useSidebarSwipe.ts';
import { useIsMobile } from './hooks/useIsMobile.ts';
import { useKeeperRouteState } from './hooks/useKeeperRouteState.ts';
import { useWebShareTarget } from './hooks/useWebShareTarget.ts';
import { TodoProvider } from './components/Todos.tsx';
import { NewTab, SightProvider } from './components/InSight.tsx';
import { SightContext } from './hooks/useSight.ts';
import { groupNotes, shuffleOrder } from './components/note-groups.ts';
import { AppHeader } from './components/AppHeader.tsx';
import { LoadingIndicator } from './components/LoadingIndicator.tsx';
import { AppLayout } from './components/app/AppLayout.tsx';
import { ExportModal } from './components/ExportModal.tsx';
import { NotesPanel } from './components/NotesPanel.tsx';
import { SidebarContainer } from './components/app/SidebarContainer.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import type { FilterType } from './components/Sidebar.tsx';
import { useAutoApplyActiveTag } from './settings.ts';
import type { NoteId, Reminder } from './db/types.ts';

const ChatPanel = lazy(async () => {
  const module = await import('./components/ChatPanel.tsx');
  return { default: module.ChatPanel };
});

function filterKey(filter: FilterType) {
  return filter.type === 'tag' ? `tag:${filter.tagName}` : filter.type;
}

const EMPTY_REMINDER_MAP = new Map<NoteId, Reminder>();

function KeeperApp() {
  const { ready, unavailable, retry } = useKeeperStartup();
  if (unavailable) {
    return (
      <main className={styles.unavailable}>
        <p role="alert">Couldn’t reach Keeper. Check your connection to the server.</p>
        <button type="button" onClick={retry}>Try again</button>
      </main>
    );
  }
  return ready ? <TodoProvider><SightProvider><KeeperContent /></SightProvider></TodoProvider> : <LoadingIndicator />;
}

function KeeperContent() {
  const { data: backup } = useBackupNotice();
  const noteMutations = useNoteMutations();
  const { acknowledgeDue } = useReminderMutations();
  const { data: reminderEntries = [] } = useReminders();
  const extensionNoteCreatedCount = useExtensionEvents();
  const { activeFilter, searchQuery, searchNavigationKey } = useKeeperRouteState();
  const [showExportModal, setShowExportModal] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [autoApplyActiveTag] = useAutoApplyActiveTag();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const acknowledgedReminderSetRef = useRef('');
  const appSettings = useAppSettings();
  const isMobile = useIsMobile();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarSwipe = useSidebarSwipe(isMobile, sidebarOpen, setSidebarOpen);
  useExtensionBadge({
    enabled: appSettings.extensionBadgeEnabled,
    extensionNoteCreatedCount,
  });

  const isChatView = activeFilter.type === 'chat';
  const isTrashView = activeFilter.type === 'trash';
  const displayedNotes = useDisplayedNotes(activeFilter, searchQuery, reminderEntries);
  const sight = useContext(SightContext);
  const [sightCollapsed, setSightCollapsed] = useState(false);
  const inbox = activeFilter.type === 'all' && searchQuery.trim() === '';
  const preserveOrder = activeFilter.type === 'duplicates' || activeFilter.type === 'reminders';
  const [shuffle, setShuffle] = useState<{
    navigationKey: string | undefined;
    order: ReturnType<typeof shuffleOrder>;
  } | null>(null);
  if (shuffle !== null && shuffle.navigationKey !== searchNavigationKey) setShuffle(null);
  const groups = groupNotes(displayedNotes, preserveOrder, inbox ? sight?.notes : undefined, sightCollapsed, shuffle?.order);
  const canShuffle = groups.regular.length > 1 || groups.pinned.length > 1 || groups.archived.length > 1 ||
    (!groups.sightCollapsed && groups.inSight.length > 1);
  const handleShuffle = () => { setShuffle({ navigationKey: searchNavigationKey, order: shuffleOrder(groups) }); };
  const remindersByNoteId = useMemo(
    () => reminderEntries.length === 0
      ? EMPTY_REMINDER_MAP
      : new Map(reminderEntries.map((entry) => [entry.note_id, entry])),
    [reminderEntries],
  );
  const unreadReminderSet = reminderEntries
    .filter((entry) => entry.surfaced_at_utc_ms !== null && entry.acknowledged_at_utc_ms === null)
    .map((entry) => entry.id)
    .sort()
    .join(',');
  useEffect(() => {
    if (unreadReminderSet === '') {
      acknowledgedReminderSetRef.current = '';
      return;
    }
    if (
      activeFilter.type !== 'reminders' ||
      acknowledgedReminderSetRef.current === unreadReminderSet
    ) return;
    acknowledgedReminderSetRef.current = unreadReminderSet;
    void acknowledgeDue().catch(() => {
      acknowledgedReminderSetRef.current = '';
    });
  }, [acknowledgeDue, activeFilter.type, unreadReminderSet]);
  const bulkActions = useBulkNoteActions({
    archiveNotes: noteMutations.archiveNotes,
    runCleanup: noteMutations.runCleanup,
    cleaningUp: noteMutations.cleaningUp,
    cleanupArchiveTaggedEnabled: appSettings.cleanupArchiveTaggedEnabled,
    cleanupAutoTagRulesEnabled: appSettings.cleanupAutoTagRulesEnabled,
    deleteNotes: noteMutations.deleteNotes,
    displayedNotes: groups.ordered,
    isTrashView,
    restoreNotes: noteMutations.restoreNotes,
    trashNotes: noteMutations.trashNotes,
  });
  const { handleBulkDelete, selectedNoteIds, selectedNotes, setSelectedNoteIds } = bulkActions;
  useWebShareTarget({ createNote: noteMutations.createNote });

  const handleSidebarClose = () => { setSidebarOpen(false); };
  const clearSelectedNotes = () => { setSelectedNoteIds(new Set()); };
  if (activeFilter.type === 'tag' && activeFilter.tagId === null) {
    return <Navigate to="/inbox" replace search={{}} />;
  }

  return (
    <div
      className={styles.app}
      {...sidebarSwipe.handlers}
      style={sidebarSwipe.drag === null ? undefined : {
        '--sidebar-drag-offset': `${String(sidebarSwipe.drag.offset)}px`,
        '--sidebar-drag-transition': 'none',
        '--sidebar-backdrop-opacity': sidebarSwipe.drag.progress,
      } as CSSProperties}
    >
      {backup?.warning != null && (
        <div className={styles.backupNotice} role="alert">{backup.warning} See Settings → System.</div>
      )}
      {backup?.pausedRestore != null && (
        <div className={styles.backupNotice} role="alert">Android sync is paused after a restore. Review your phone before resuming in Settings → Backup &amp; Import.</div>
      )}
      {!isChatView && (
        <AppHeader
          bulkActions={bulkActions}
          isMobile={isMobile}
          onAddTagToNotes={noteMutations.addTagToNotes}
          onOpenExport={() => { setShowExportModal(true); }}
          onRemoveTagFromNotes={noteMutations.removeTagFromNotes}
          searchInputRef={searchInputRef}
          onShuffle={canShuffle ? handleShuffle : undefined}
          onToggleSidebar={() => { setSidebarOpen((v) => !v); }}
        />
      )}
      <main className={isChatView ? `${styles.main} ${styles.chatMain}` : styles.main}>
        <Suspense fallback={<p className={styles.loading}>Loading...</p>}>
          <AppLayout
            sidebarOpen={sidebarOpen || sidebarSwipe.drag !== null}
            onSidebarClose={handleSidebarClose}
            isMobile={isMobile}
            sidebar={(
              <SidebarContainer
                advancedModeEnabled={appSettings.advancedModeEnabled}
                clearSelectedNotes={clearSelectedNotes}
                isMobile={isMobile}
                onOpenSettings={() => { setShowSettings(true); }}
                onSidebarClose={handleSidebarClose}
                sidebarOpen={sidebarOpen}
              />
            )}
            settingsModal={showSettings && (
              <SettingsModal
                onClose={() => { setShowSettings(false); }}
              />
            )}
          >
            {isChatView ? (
              <ChatPanel advancedModeEnabled={appSettings.advancedModeEnabled} />
            ) : (
              <NotesPanel
                key={filterKey(activeFilter)}
                searchInputRef={searchInputRef}
                groups={groups}
                onToggleSight={() => { setSightCollapsed(collapsed => !collapsed); }}
                remindersByNoteId={remindersByNoteId}
                selectedNoteIds={selectedNoteIds}
                setSelectedNoteIds={setSelectedNoteIds}
                autoApplyActiveTag={autoApplyActiveTag}
                isMobile={isMobile}
                linkPreviewDisplayEnabled={appSettings.linkPreviewDisplayEnabled}
                quickAddAutofocusEnabled={appSettings.quickAddAutofocusEnabled}
                advancedModeEnabled={appSettings.advancedModeEnabled}
                showSettings={showSettings}
              />
            )}
          </AppLayout>
        </Suspense>
      </main>
      {showExportModal && selectedNoteIds.size > 0 && (
        <ExportModal
          notes={selectedNotes}
          deletesPermanently={isTrashView}
          onClose={() => { setShowExportModal(false); }}
          onDelete={() => { void handleBulkDelete(); }}
        />
      )}
    </div>
  );
}

function App() {
  return (
    <Suspense fallback={<LoadingIndicator />}>
      <RouterProvider router={router} />
    </Suspense>
  );
}

interface KeeperSearch {
  q?: string;
}

function validateSearch(search: Record<string, unknown>): KeeperSearch {
  return typeof search['q'] === 'string' && search['q'] !== ''
    ? { q: search['q'] }
    : {};
}

const rootRoute = createRootRoute({
  component: Outlet,
  validateSearch,
  notFoundComponent: () => <Navigate to="/inbox" replace search={{}} />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => <Navigate to="/inbox" replace search={{}} />,
});

const newTabRoute = createRoute({ getParentRoute: () => rootRoute, path: 'new-tab', component: NewTab });
const inboxRoute = createRoute({ getParentRoute: () => rootRoute, path: 'inbox', component: KeeperApp });
const untaggedRoute = createRoute({ getParentRoute: () => rootRoute, path: 'untagged', component: KeeperApp });
const archiveRoute = createRoute({ getParentRoute: () => rootRoute, path: 'archive', component: KeeperApp });
const linksRoute = createRoute({ getParentRoute: () => rootRoute, path: 'links', component: KeeperApp });
const todosRoute = createRoute({ getParentRoute: () => rootRoute, path: 'todos', component: KeeperApp });
const remindersRoute = createRoute({ getParentRoute: () => rootRoute, path: 'reminders', component: KeeperApp });
const duplicatesRoute = createRoute({ getParentRoute: () => rootRoute, path: 'duplicates', component: KeeperApp });
const trashRoute = createRoute({ getParentRoute: () => rootRoute, path: 'trash', component: KeeperApp });
const shareRoute = createRoute({ getParentRoute: () => rootRoute, path: 'share', component: KeeperApp });
const tagRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'tag/$tagName',
  params: {
    parse: ({ tagName }) => {
      return tagName !== '' ? { tagName } : false;
    },
    stringify: ({ tagName }) => ({ tagName }),
  },
  component: KeeperApp,
});
const chatRoute = createRoute({ getParentRoute: () => rootRoute, path: 'chat', component: KeeperApp });

const routeTree = rootRoute.addChildren([
  indexRoute,
  newTabRoute,
  inboxRoute,
  untaggedRoute,
  archiveRoute,
  linksRoute,
  todosRoute,
  remindersRoute,
  duplicatesRoute,
  trashRoute,
  shareRoute,
  tagRoute,
  chatRoute,
]);

const router = createRouter({
  routeTree,
  defaultPendingComponent: LoadingIndicator,
  defaultPendingMs: 0,
  defaultPendingMinMs: 0,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

export default App;
