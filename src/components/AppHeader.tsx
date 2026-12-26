import { useRef, useState, type RefObject } from 'react';
import { clsx } from 'clsx';
import { Icon } from './Icon.tsx';
import { NoteSearch } from './NoteSearch.tsx';
import { TagApplier } from './TagApplier.tsx';
import type { useBulkNoteActions } from '../hooks/useBulkNoteActions.ts';
import { useAttempt } from '../hooks/useAttempt.ts';
import { useKeeperRouteState } from '../hooks/useKeeperRouteState.ts';
import { useNoteMutations, useTags } from '../hooks/useKeeperQuery.ts';
import type { NoteId } from '../db/types.ts';
import styles from './AppHeader.module.css';

interface AppHeaderProps {
  bulkActions: ReturnType<typeof useBulkNoteActions>;
  isMobile: boolean;
  onAddTagToNotes: (noteIds: NoteId[], tagName: string) => Promise<void>;
  onOpenExport: () => void;
  onRemoveTagFromNotes: (noteIds: NoteId[], tagName: string) => Promise<void>;
  onShuffle: (() => void) | undefined;
  onToggleSidebar: () => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
}

export function AppHeader({
  bulkActions,
  isMobile,
  onAddTagToNotes,
  onOpenExport,
  onRemoveTagFromNotes,
  onShuffle,
  onToggleSidebar,
  searchInputRef,
}: AppHeaderProps) {
  const attempt = useAttempt();
  const [showBulkTagApplier, setShowBulkTagApplier] = useState(false);
  const { deduplicateNotes, deduplicating } = useNoteMutations();
  const [deduplicateStatus, setDeduplicateStatus] = useState('');
  const bulkTagBtnRef = useRef<HTMLButtonElement>(null);
  const { data: allTags } = useTags();
  const { activeFilter, filters, searchQuery, isTrashView } = useKeeperRouteState();
  const isArchiveView = filters.scope === 'archive';
  // Deduplication acts on the entire collection. Never offer it on a subset.
  const canDeduplicate = activeFilter.type === 'duplicates' && searchQuery.trim() === '' &&
    filters.scope === undefined && filters.links !== true && filters.count === undefined && (filters.tags?.length ?? 0) === 0;
  const {
    bulkAppliedTags,
    bulkIndeterminateTags,
    clearSelection,
    cleanupEnabled,
    cleanupStatus,
    handleBulkArchive,
    handleBulkDelete,
    handleBulkRestore,
    handleRunCleanupActions,
    selectedNoteIds,
  } = bulkActions;
  if (showBulkTagApplier && selectedNoteIds.size === 0) setShowBulkTagApplier(false);
  const handleAddTagToSelectedNotes = async (noteIds: NoteId[], tagName: string) => {
    await onAddTagToNotes(noteIds, tagName);
    setShowBulkTagApplier(false);
  };
  const handleRemoveTagFromSelectedNotes = async (noteIds: NoteId[], tagName: string) => {
    await onRemoveTagFromNotes(noteIds, tagName);
    setShowBulkTagApplier(false);
  };

  const handleDeduplicate = async () => {
    setDeduplicateStatus('');
    try {
      const { removedNoteCount } = await deduplicateNotes();
      clearSelection();
      setDeduplicateStatus(removedNoteCount === 0
        ? 'No duplicates found.'
        : `Moved ${String(removedNoteCount)} duplicate${removedNoteCount === 1 ? '' : 's'} to Trash.`);
    } catch {
      setDeduplicateStatus('Could not deduplicate notes. Please try again.');
    }
  };

  return (
    <header className={styles.header}>
      {isMobile && (
        <button
          className={styles.hamburgerButton}
          onClick={onToggleSidebar}
          aria-label="Toggle sidebar"
        >
          <Icon name="menu" size={24} />
        </button>
      )}
      <NoteSearch
        allTags={allTags}
        clearSelection={clearSelection}
        isMobile={isMobile}
        searchInputRef={searchInputRef}
      />
      <div className={styles.actions}>
        {selectedNoteIds.size > 0 && (
          <span className={styles.bulkCount}>{selectedNoteIds.size} selected</span>
        )}
        {canDeduplicate && (
          <>
            {deduplicateStatus !== '' && (
              <span className={styles.status} role="status">{deduplicateStatus}</span>
            )}
            <button
              className={styles.actionButton}
              onClick={() => { void handleDeduplicate(); }}
              title="Deduplicate all notes"
              aria-label="Deduplicate all notes"
              disabled={deduplicating}
            >
              {isMobile ? <Icon name="merge" size={20} /> : deduplicating ? 'Deduplicating…' : 'Deduplicate'}
            </button>
          </>
        )}
        {cleanupStatus !== '' && (
          <span className={styles.status} role="status">{cleanupStatus}</span>
        )}
        <button
          className={styles.actionButton}
          onClick={() => { attempt(handleRunCleanupActions()); }}
          title="Clean up notes"
          aria-label="Clean up notes"
          disabled={!cleanupEnabled}
        >
          <Icon name="auto_mode" size={20} />
        </button>
        <button
          className={styles.actionButton}
          onClick={onShuffle}
          title="Shuffle notes"
          aria-label="Shuffle notes"
          disabled={onShuffle === undefined}
        >
          <Icon name="shuffle" size={20} />
        </button>
        {selectedNoteIds.size > 0 && (
          <div className={styles.bulkActions}>
            {isTrashView && (
              <button
                className={styles.actionButton}
                onClick={() => { attempt(handleBulkRestore()); }}
                title="Restore"
              >
                {isMobile ? <Icon name="restore_from_trash" size={20} /> : 'Restore'}
              </button>
            )}
            {!isTrashView && (
              <div className={styles.tagButtonWrap}>
                <button
                  ref={bulkTagBtnRef}
                  className={styles.actionButton}
                  onClick={() => { setShowBulkTagApplier((v) => !v); }}
                  title="Label"
                >
                  {isMobile ? <Icon name="label" size={20} /> : 'Label'}
                </button>
                {showBulkTagApplier && (
                  <TagApplier
                    noteIds={Array.from(selectedNoteIds)}
                    appliedTags={bulkAppliedTags}
                    indeterminateTags={bulkIndeterminateTags}
                    allTags={allTags}
                    onAddTag={handleAddTagToSelectedNotes}
                    onRemoveTag={handleRemoveTagFromSelectedNotes}
                    onClose={() => { setShowBulkTagApplier(false); }}
                    anchorRef={bulkTagBtnRef}
                    direction="down"
                  />
                )}
              </div>
            )}
            {!isArchiveView && !isTrashView && (
              <button
                className={styles.actionButton}
                onClick={() => { attempt(handleBulkArchive()); }}
                title="Archive"
              >
                {isMobile ? <Icon name="archive" size={20} /> : 'Archive'}
              </button>
            )}
            {!isMobile && (
              <button
                className={styles.actionButton}
                onClick={onOpenExport}
              >
                Export
              </button>
            )}
            <button
              className={clsx(styles.actionButton, styles.deleteButton)}
              onClick={() => { attempt(handleBulkDelete()); }}
              title="Delete"
            >
              {isMobile ? <Icon name="delete" size={20} /> : 'Delete'}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
