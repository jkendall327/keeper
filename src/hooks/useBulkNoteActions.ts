import { useEffect, useEffectEvent, useState } from 'react';
import type { NoteId, NoteWithTags, Tag } from '../db/types.ts';
import { useAttempt } from './useAttempt.ts';
import { useTransientState } from './useTransientState.ts';

interface UseBulkNoteActionsOptions {
  archiveNotes: (ids: NoteId[]) => Promise<void>;
  runCleanup: (options: { autoTag: boolean; archiveTagged: boolean }) => Promise<{ matchedNoteCount: number; archivedNoteCount: number }>;
  cleaningUp: boolean;
  cleanupArchiveTaggedEnabled: boolean;
  cleanupAutoTagRulesEnabled: boolean;
  deleteNotes: (ids: NoteId[]) => Promise<void>;
  displayedNotes: NoteWithTags[];
  isTrashView: boolean;
  restoreNotes: (ids: NoteId[]) => Promise<void>;
  trashNotes: (ids: NoteId[]) => Promise<void>;
}

async function deleteOrTrashSelectedNotes(
  ids: NoteId[],
  isTrashView: boolean,
  deleteNotes: (ids: NoteId[]) => Promise<void>,
  trashNotes: (ids: NoteId[]) => Promise<void>,
): Promise<boolean> {
  if (ids.length === 0) return false;
  if (isTrashView) {
    if (!window.confirm(`Permanently delete ${String(ids.length)} selected note${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) return false;
    await deleteNotes(ids);
  } else {
    await trashNotes(ids);
  }
  return true;
}

export function useBulkNoteActions({
  archiveNotes,
  runCleanup,
  cleaningUp,
  cleanupArchiveTaggedEnabled,
  cleanupAutoTagRulesEnabled,
  deleteNotes,
  displayedNotes,
  isTrashView,
  restoreNotes,
  trashNotes,
}: UseBulkNoteActionsOptions) {
  const attempt = useAttempt();
  const [selection, setSelectedNoteIds] = useState<Set<NoteId>>(new Set());
  const [cleanupStatus, showCleanupStatus] = useTransientState('', 3500);

  const selectedNotes = displayedNotes.filter((note) => selection.has(note.id));
  const selectedNoteIds = selectedNotes.length === selection.size
    ? selection
    : new Set(selectedNotes.map((note) => note.id));
  // Reconcile before exposing actions so a background refresh cannot leave
  // invisible notes selected or burn notes absent from the export preview.
  if (selectedNoteIds !== selection) setSelectedNoteIds(selectedNoteIds);

  const clearSelection = () => {
    setSelectedNoteIds(new Set());
  };

  const handleSelectAll = () => {
    setSelectedNoteIds(new Set(displayedNotes.map(note => note.id)));
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedNoteIds);
    if (await deleteOrTrashSelectedNotes(ids, isTrashView, deleteNotes, trashNotes)) {
      clearSelection();
    }
  };

  const handleSelectionKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || displayedNotes.length === 0) return;
    const selectAll = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a';
    if (!selectAll && (selectedNoteIds.size === 0 || (event.key !== 'Delete' && event.key !== 'Escape'))) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
    if (document.querySelector('[role="dialog"], dialog[open]') !== null) return;

    event.preventDefault();
    if (selectAll) {
      if (selectedNoteIds.size !== displayedNotes.length) handleSelectAll();
    } else if (event.key === 'Escape') {
      clearSelection();
    } else {
      attempt(handleBulkDelete());
    }
  });

  useEffect(() => {
    document.addEventListener('keydown', handleSelectionKey);
    return () => { document.removeEventListener('keydown', handleSelectionKey); };
  }, []);

  const handleBulkRestore = async () => {
    const ids = Array.from(selectedNoteIds);
    if (ids.length === 0) return;
    await restoreNotes(ids);
    clearSelection();
  };

  const handleBulkArchive = async () => {
    const ids = Array.from(selectedNoteIds);
    if (ids.length === 0) return;
    await archiveNotes(ids);
    clearSelection();
  };

  const handleRunCleanupActions = async () => {
    if (!cleanupAutoTagRulesEnabled && !cleanupArchiveTaggedEnabled) return;
    if (cleaningUp) return;
    const { matchedNoteCount, archivedNoteCount } = await runCleanup({
      autoTag: cleanupAutoTagRulesEnabled,
      archiveTagged: cleanupArchiveTaggedEnabled,
    });
    clearSelection();
    const statusParts: string[] = [];
    if (cleanupAutoTagRulesEnabled) {
      statusParts.push(`${String(matchedNoteCount)} matched`);
    }
    statusParts.push(`${String(archivedNoteCount)} archived`);
    showCleanupStatus(statusParts.join(', '));
  };

  let bulkAppliedTags: Tag[] = [];
  let bulkIndeterminateTags: Tag[] = [];

  if (selectedNotes.length > 0) {
    const tagCounts = new Map<number, { tag: Tag; count: number }>();
    for (const note of selectedNotes) {
      for (const tag of note.tags) {
        const key = tag.id;
        const entry = tagCounts.get(key);
        if (entry !== undefined) {
          entry.count++;
        } else {
          tagCounts.set(key, { tag, count: 1 });
        }
      }
    }

    const applied: Tag[] = [];
    const indeterminate: Tag[] = [];
    for (const { tag, count } of tagCounts.values()) {
      if (count === selectedNotes.length) {
        applied.push(tag);
      } else {
        indeterminate.push(tag);
      }
    }
    bulkAppliedTags = applied;
    bulkIndeterminateTags = indeterminate;
  }

  return {
    bulkAppliedTags,
    bulkIndeterminateTags,
    clearSelection,
    cleanupEnabled: !cleaningUp && (cleanupAutoTagRulesEnabled || cleanupArchiveTaggedEnabled),
    cleanupStatus,
    handleBulkArchive,
    handleBulkDelete,
    handleBulkRestore,
    handleRunCleanupActions,
    handleSelectAll,
    selectedNoteIds,
    selectedNotes,
    setSelectedNoteIds,
  };
}
