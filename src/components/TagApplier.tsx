import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { tagOptions, tagDisplayIcon, type NoteId, type Tag } from '../db/types.ts';
import { useAttempt } from '../hooks/useAttempt.ts';
import { Icon } from './Icon.tsx';
import styles from './TagApplier.module.css';

const POPOVER_VIEWPORT_PADDING = 8;

interface TagApplierProps {
  /** IDs of the notes to tag (supports single or bulk) */
  noteIds: NoteId[];
  /** Tags currently applied to the target note(s) */
  appliedTags: Tag[];
  /** Tags applied to some but not all target notes (indeterminate state) */
  indeterminateTags?: Tag[];
  /** All tags that exist in the system */
  allTags: Tag[];
  onAddTag: (noteIds: NoteId[], tagName: string) => Promise<void>;
  onRemoveTag: (noteIds: NoteId[], tagName: string) => Promise<void>;
  onClose: () => void;
  /** Element to anchor the popover to */
  anchorRef?: React.RefObject<HTMLElement | null>;
  /** Which direction the popover expands from the anchor (default: "up") */
  direction?: 'up' | 'down';
}

export function TagApplier({
  noteIds,
  appliedTags,
  indeterminateTags,
  allTags,
  onAddTag,
  onRemoveTag,
  onClose,
  anchorRef,
  direction = 'up',
}: TagApplierProps) {
  const attempt = useAttempt();
  const [inputValue, setInputValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Position the popover relative to the anchor button on mount.
  useLayoutEffect(() => {
    const anchor = anchorRef?.current;
    const panel = panelRef.current;
    if (anchor === null || anchor === undefined || panel === null) return;
    const rect = anchor.getBoundingClientRect();
    const top = direction === 'down' ? rect.bottom + window.scrollY : rect.top + window.scrollY;
    const panelWidth = panel.offsetWidth;
    const viewportLeft = window.scrollX + POPOVER_VIEWPORT_PADDING;
    const viewportRight = window.scrollX + document.documentElement.clientWidth - POPOVER_VIEWPORT_PADDING;
    const preferredLeft = rect.left + window.scrollX;
    const fallbackLeft = rect.right + window.scrollX - panelWidth;
    const left = preferredLeft + panelWidth <= viewportRight
      ? preferredLeft
      : Math.max(viewportLeft, fallbackLeft);

    panel.style.top = `${String(top)}px`;
    panel.style.left = `${String(left)}px`;
  }, [anchorRef, direction]);

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Close on outside click
  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panelRef.current !== null && !panelRef.current.contains(target)) {
        // Don't close if clicking the anchor button itself (it toggles)
        if (anchorRef?.current?.contains(target) === true) return;
        onClose();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => { document.removeEventListener('pointerdown', handlePointerDown, true); };
  }, [onClose, anchorRef]);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      onClose();
      anchorRef?.current?.focus();
    };
    document.addEventListener('keydown', handleKey);
    return () => { document.removeEventListener('keydown', handleKey); };
  }, [onClose, anchorRef]);

  const appliedSet = new Set(appliedTags.map((t) => t.name));
  const indeterminateSet = new Set((indeterminateTags ?? []).map((t) => t.name));

  const isApplied = (tagName: string) => appliedSet.has(tagName);
  const isIndeterminate = (tagName: string) => indeterminateSet.has(tagName);

  const handleToggleTag = async (tagName: string) => {
    // Indeterminate or unchecked → apply to all; fully applied → remove from all
    const shouldRemove = isApplied(tagName) && !isIndeterminate(tagName);
    if (shouldRemove) {
      await onRemoveTag(noteIds, tagName);
    } else {
      await onAddTag(noteIds, tagName);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      const name = inputValue.trim();
      if (name === '') return;
      attempt(handleToggleTag(name).then(() => { setInputValue(''); }));
    }
  };

  const options = tagOptions(allTags);
  const filteredTags = inputValue.trim() === ''
    ? options
    : options.filter((t) => t.name.toLowerCase().includes(inputValue.trim().toLowerCase()));

  const popover = (
    <div
      ref={panelRef}
      className={styles.panel}
      style={anchorRef !== undefined ? { position: 'absolute', ...(direction === 'up' ? { transform: 'translateY(-100%)' } : {}) } : undefined}
      onClick={(e) => { e.stopPropagation(); }}
      onPointerDown={(e) => { e.stopPropagation(); }}
    >
      <div className={styles.header}>{noteIds.length > 1 ? `Label ${String(noteIds.length)} notes` : 'Label note'}</div>
      <div className={styles.inputRow}>
        <input
          ref={inputRef}
          type="text"
          className={styles.input}
          placeholder="Enter label name"
          value={inputValue}
          onChange={(e) => { setInputValue(e.target.value); }}
          onKeyDown={handleKeyDown}
        />
      </div>
      <div className={styles.list}>
        {filteredTags.map((tag) => (
          <label
            key={tag.id}
            className={styles.item}
          >
            <IndeterminateCheckbox
              checked={isApplied(tag.name) || isIndeterminate(tag.name)}
              indeterminate={isIndeterminate(tag.name)}
              onChange={() => { attempt(handleToggleTag(tag.name)); }}
            />
            <Icon name={tagDisplayIcon(tag)} size={18} />
            <span className={styles.name}>{tag.name}</span>
          </label>
        ))}
        {filteredTags.length === 0 && inputValue.trim() !== '' && (
          <div className={styles.empty}>
            Press Enter to create &ldquo;{inputValue.trim()}&rdquo;
          </div>
        )}
      </div>
    </div>
  );

  return anchorRef !== undefined
    ? createPortal(popover, document.body)
    : popover;
}

function IndeterminateCheckbox({ checked, indeterminate, onChange }: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current !== null) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" checked={checked} onChange={onChange} />;
}
