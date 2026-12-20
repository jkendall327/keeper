import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNoteGridSelection } from '../hooks/useNoteGridSelection.ts';
import { toNoteId, type NoteId, type NoteWithTags, type Reminder, type Tag } from '../db/types.ts';
import { Icon } from './Icon.tsx';
import type { NoteGroups } from './note-groups.ts';
import { NoteCard } from './NoteCard.tsx';
import { NoteMasonryGroup, type FindNotesInBounds } from './NoteMasonryGroup.tsx';
import { useElementWidth } from '../hooks/useObservedLayout.ts';
import type { NoteCommands } from './note-commands.ts';
import styles from './NoteGrid.module.css';

interface NoteGridProps {
  groups: NoteGroups;
  onToggleSight: () => void;
  remindersByNoteId: ReadonlyMap<NoteId, Reminder>;
  allTags: Tag[];
  searchQuery?: string;
  substringSearch?: boolean;
  onTagSelect?: (tag: Tag) => void;
  onSelect: (note: NoteWithTags) => void;
  noteCommands: NoteCommands;
  selectedNoteIds: Set<NoteId>;
  onBulkSelect: (ids: Set<NoteId>) => void;
  onClearSelection: () => void;
  showLinkPreviews: boolean;
  isMobile: boolean;
  isTrashView?: boolean;
  topContent?: ReactNode;
}

export const NoteGrid = memo(function NoteGrid({
  groups, onToggleSight, remindersByNoteId, allTags, onSelect, noteCommands, selectedNoteIds, onBulkSelect, onClearSelection,
  showLinkPreviews, isMobile, isTrashView, topContent, searchQuery = '', substringSearch = false, onTagSelect,
}: NoteGridProps) {
  const layoutReadersRef = useRef(new Map<string, FindNotesInBounds>());
  const findNotesInBounds: FindNotesInBounds = (bounds) =>
    [...layoutReadersRef.current.values()].flatMap((findNotes) => findNotes(bounds));
  const { wrapperRef, rectangleRef, isDraggingRef, handleMouseDown } = useNoteGridSelection(
    selectedNoteIds, onBulkSelect, onClearSelection, findNotesInBounds,
  );
  const setLayoutReader = (group: string, reader: FindNotesInBounds | null) => {
    if (reader === null) layoutReadersRef.current.delete(group);
    else layoutReadersRef.current.set(group, reader);
  };

  const [laneProbe, setLaneProbe] = useState<HTMLDivElement | null>(null);
  const probedLaneWidth = useElementWidth(laneProbe);
  const minimumLaneWidth = isMobile ? null : probedLaneWidth;
  // Offscreen cards unmount, so keep the one being used mounted while it scrolls
  // away, for example with keyboard focus or an open label menu.
  const [activeNoteId, setActiveNoteId] = useState<NoteId | null>(null);
  const trackActiveNote = (event: React.SyntheticEvent) => {
    const card = (event.target as HTMLElement).closest('[data-note-id]');
    const id = card?.getAttribute('data-note-id');
    if (id !== undefined && id !== null && id !== activeNoteId) setActiveNoteId(toNoteId(id));
  };

  const lastClickedRef = useRef<NoteId | null>(null);

  const { pinned, inSight, sightCollapsed, regular, archived, ordered: flatNotes } = groups;
  // Read the order through a ref so click handlers, and therefore every card,
  // stay unchanged when a note is added or refreshed.
  const flatNotesRef = useRef(flatNotes);
  useLayoutEffect(() => {
    flatNotesRef.current = flatNotes;
  });

  const handleNoteClick = (note: NoteWithTags, e?: React.MouseEvent) => {
    // If we just finished a drag, don't do anything
    if (isDraggingRef.current) return;

    if (e?.shiftKey === true && lastClickedRef.current !== null) {
      // Shift-click: range select
      const flatNotes = flatNotesRef.current;
      const lastIdx = flatNotes.findIndex((n) => n.id === lastClickedRef.current);
      const curIdx = flatNotes.findIndex((n) => n.id === note.id);
      if (lastIdx !== -1 && curIdx !== -1) {
        const start = Math.min(lastIdx, curIdx);
        const end = Math.max(lastIdx, curIdx);
        const rangeIds = new Set(selectedNoteIds);
        for (let i = start; i <= end; i++) {
          const n = flatNotes[i];
          if (n !== undefined) rangeIds.add(n.id);
        }
        onBulkSelect(rangeIds);
      }
      return;
    }

    if (e?.ctrlKey === true || e?.metaKey === true) {
      // Ctrl/Cmd-click: toggle single note
      const newSet = new Set(selectedNoteIds);
      if (newSet.has(note.id)) {
        newSet.delete(note.id);
      } else {
        newSet.add(note.id);
      }
      lastClickedRef.current = note.id;
      onBulkSelect(newSet);
      return;
    }

    // If already in selection mode, plain tap toggles selection
    if (selectedNoteIds.size > 0) {
      const newSet = new Set(selectedNoteIds);
      if (newSet.has(note.id)) {
        newSet.delete(note.id);
      } else {
        newSet.add(note.id);
      }
      lastClickedRef.current = note.id;
      if (newSet.size === 0) {
        onClearSelection();
      } else {
        onBulkSelect(newSet);
      }
      return;
    }

    // Plain click: clear selection, open modal
    lastClickedRef.current = note.id;
    onClearSelection();
    onSelect(note);
  };

  const handleLongPress = (note: NoteWithTags) => {
    const newSet = new Set(selectedNoteIds);
    if (newSet.has(note.id)) {
      newSet.delete(note.id);
    } else {
      newSet.add(note.id);
    }
    lastClickedRef.current = note.id;
    if (newSet.size === 0) {
      onClearSelection();
    } else {
      onBulkSelect(newSet);
    }
  };

  const renderCard = (note: NoteWithTags) => (
    <NoteCard
      note={note}
      searchQuery={searchQuery}
      substringSearch={substringSearch}
      {...(onTagSelect === undefined ? {} : { onTagSelect })}
      reminder={remindersByNoteId.get(note.id) ?? null}
      allTags={allTags}
      onSelect={handleNoteClick}
      onSelectionToggle={handleLongPress}
      onLongPress={handleLongPress}
      noteCommands={noteCommands}
      isSelected={selectedNoteIds.has(note.id)}
      showLinkPreviews={showLinkPreviews}
      isMobile={isMobile}
      {...(isTrashView !== undefined ? { isTrashView } : {})}
    />
  );

  const renderGroup = (name: string, group: NoteWithTags[]) => (
    <NoteMasonryGroup
      name={name}
      notes={group}
      minimumLaneWidth={minimumLaneWidth}
      keepMountedNoteId={activeNoteId}
      renderCard={renderCard}
      onLayoutReader={setLayoutReader}
    />
  );

  return (
    <div
      ref={wrapperRef}
      className={styles.wrapper}
      onMouseDown={handleMouseDown}
      onFocusCapture={trackActiveNote}
      onPointerDownCapture={trackActiveNote}
    >
      <div className={styles.content}>
        <div ref={setLaneProbe} className={styles.laneProbe} aria-hidden="true" />
        {topContent}
        {pinned.length > 0 && renderGroup('pinned', pinned)}
        {inSight.length > 0 && (
          <section aria-labelledby="in-sight-heading">
            <h2 id="in-sight-heading" className={styles.sightHeading}>
              <button type="button" aria-expanded={!sightCollapsed} onClick={onToggleSight}>
                <Icon name="visibility" size={18} /> In sight
                <Icon name="chevron_right" size={18} className={styles.chevron} />
              </button>
            </h2>
            {!sightCollapsed && renderGroup('in-sight', inSight)}
          </section>
        )}
        {(inSight.length > 0 ? !sightCollapsed : pinned.length > 0) && regular.length > 0 && (
          <div className={styles.divider} />
        )}
        {regular.length > 0 && renderGroup('regular', regular)}
        {(pinned.length > 0 || inSight.length > 0 || regular.length > 0) && archived.length > 0 && (
          <div className={styles.divider} />
        )}
        {archived.length > 0 && renderGroup('archived', archived)}
      </div>
      {createPortal(
        <div ref={rectangleRef} className={styles.selectionRectangle} hidden aria-hidden="true" />,
        document.body,
      )}
    </div>
  );
}, noteGridPropsEqual);

function noteGridPropsEqual(previous: NoteGridProps, next: NoteGridProps) {
  return previous.substringSearch === next.substringSearch &&
    previous.searchQuery === next.searchQuery &&
    previous.onTagSelect === next.onTagSelect &&
    previous.groups === next.groups &&
    previous.onToggleSight === next.onToggleSight &&
    previous.remindersByNoteId === next.remindersByNoteId &&
    previous.allTags === next.allTags &&
    previous.onSelect === next.onSelect &&
    previous.onBulkSelect === next.onBulkSelect &&
    previous.onClearSelection === next.onClearSelection &&
    previous.showLinkPreviews === next.showLinkPreviews &&
    previous.isMobile === next.isMobile &&
    previous.isTrashView === next.isTrashView &&
    previous.topContent === next.topContent &&
    setsEqual(previous.selectedNoteIds, next.selectedNoteIds);
}

function setsEqual<T>(previous: Set<T>, next: Set<T>) {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const value of previous) {
    if (!next.has(value)) return false;
  }
  return true;
}
