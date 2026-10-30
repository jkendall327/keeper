import { useLayoutEffect, useState, type ReactNode } from 'react';
import { defaultRangeExtractor, measureElement, useWindowVirtualizer } from '@tanstack/react-virtual';
import type { NoteId, NoteWithTags } from '../db/types.ts';
import { useDocumentTop, useElementWidth } from '../hooks/useObservedLayout.ts';
import styles from './NoteGrid.module.css';

export const MASONRY_GAP = 16;
// Every unmeasured card uses the same estimate, so cards are placed strictly left
// to right, row after row, and keep that order when notes are added or removed.
const CARD_ESTIMATE = 150;
const OVERSCAN_ROWS = 4;

export interface SelectionBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type FindNotesInBounds = (bounds: SelectionBounds) => NoteId[];

interface NoteMasonryGroupProps {
  name: string;
  notes: NoteWithTags[];
  /** The narrowest a lane may be, or null for a single lane. */
  minimumLaneWidth: number | null;
  /** Notes kept mounted while offscreen, such as the one holding keyboard focus. */
  keepMountedNoteId: NoteId | null;
  renderCard: (note: NoteWithTags) => ReactNode;
  /** Receives this group's hit-test for rectangle selection while it is mounted. */
  onLayoutReader: (name: string, reader: FindNotesInBounds | null) => void;
}

export function NoteMasonryGroup({ name, notes, minimumLaneWidth, keepMountedNoteId, renderCard, onLayoutReader }: NoteMasonryGroupProps) {
  // The virtualizer is one mutable object, so React Compiler would cache the
  // first set of visible cards. Cards themselves stay memoized.
  'use no memo';
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const scrollMargin = useDocumentTop(container);
  const width = useElementWidth(container);
  const lanes = minimumLaneWidth === null || minimumLaneWidth <= 0
    ? 1
    : Math.max(1, Math.floor((width + MASONRY_GAP) / (minimumLaneWidth + MASONRY_GAP)));
  const keepMountedIndex = keepMountedNoteId === null ? -1 : notes.findIndex((note) => note.id === keepMountedNoteId);

  const virtualizer = useWindowVirtualizer({
    count: notes.length,
    estimateSize: () => CARD_ESTIMATE,
    getItemKey: (index) => notes[index]?.id ?? index,
    lanes,
    gap: MASONRY_GAP,
    overscan: OVERSCAN_ROWS,
    scrollMargin,
    measureElement: (element, entry, instance) => {
      // A card always has padding and borders; zero means it could not be laid out.
      const size = measureElement(element, entry, instance);
      return size > 0 ? size : CARD_ESTIMATE;
    },
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (keepMountedIndex === -1 || indexes.includes(keepMountedIndex)) return indexes;
      return [...indexes, keepMountedIndex].sort((a, b) => a - b);
    },
  });

  useLayoutEffect(() => {
    if (container === null) return;
    onLayoutReader(name, (bounds) => {
      // Hit-test computed positions so offscreen cards can be selected too.
      const rect = container.getBoundingClientRect();
      const laneWidth = (rect.width - MASONRY_GAP * (lanes - 1)) / lanes;
      const matched: NoteId[] = [];
      for (const item of virtualizer.measurementsCache) {
        const left = rect.left + item.lane * (laneWidth + MASONRY_GAP);
        const top = rect.top + item.start - scrollMargin;
        if (bounds.left < left + laneWidth && bounds.right > left && bounds.top < top + item.size && bounds.bottom > top) {
          matched.push(item.key as NoteId);
        }
      }
      return matched;
    });
    return () => { onLayoutReader(name, null); };
  }, [container, lanes, name, onLayoutReader, scrollMargin, virtualizer]);

  const laneWidth = `calc((100% - ${String(MASONRY_GAP * (lanes - 1))}px) / ${String(lanes)})`;

  return (
    <div ref={setContainer} className={styles.grid} style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((item) => {
        const note = notes[item.index];
        if (note === undefined) return null;
        return (
          <div
            key={item.key}
            ref={virtualizer.measureElement}
            data-index={item.index}
            data-lane={item.lane}
            className={styles.item}
            style={{
              width: laneWidth,
              left: `calc((${laneWidth} + ${String(MASONRY_GAP)}px) * ${String(item.lane)})`,
              transform: `translateY(${String(item.start - scrollMargin)}px)`,
            }}
          >
            {renderCard(note)}
          </div>
        );
      })}
    </div>
  );
}
