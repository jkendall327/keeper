import { memo, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { useAttempt } from '../hooks/useAttempt.ts';
import { TodoCheck } from './Todos.tsx';
import { isTodoTag, tagDisplayIcon, type NoteWithTags, type Reminder, type Tag } from '../db/types.ts';
import { formatReminderDateTime } from '../utils/reminders.ts';
import { Icon } from './Icon.tsx';
import { MarkdownPreview } from './MarkdownPreview.tsx';
import { highlightText } from '../utils/search-highlights.ts';
import { NoteActions } from './NoteActions.tsx';
import { TagApplier } from './TagApplier.tsx';
import { selectNotePreviewImage, type SelectedPreviewImage } from './link-preview-selection.ts';
import type { NoteCommands } from './note-commands.ts';
import styles from './NoteCard.module.css';

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 10;
const DEFAULT_PREVIEW_ASPECT_RATIO = '16 / 9';
const noteDateFormatter = new Intl.DateTimeFormat();

interface NoteCardProps {
  note: NoteWithTags;
  reminder: Reminder | null;
  allTags: Tag[];
  searchQuery?: string;
  substringSearch?: boolean;
  onTagSelect?: (tag: Tag) => void;
  onSelect: (note: NoteWithTags, e?: React.MouseEvent) => void;
  onSelectionToggle: (note: NoteWithTags) => void;
  onLongPress: (note: NoteWithTags) => void;
  noteCommands: NoteCommands;
  isSelected?: boolean;
  showLinkPreviews: boolean;
  isMobile: boolean;
  isTrashView?: boolean;
}

// Memoized so adding or refreshing one note does not re-render every other card.
export const NoteCard = memo(function NoteCard({ note, reminder, allTags, onSelect, onSelectionToggle, onLongPress, noteCommands, isSelected, showLinkPreviews, isMobile, isTrashView, searchQuery = '', substringSearch = false, onTagSelect }: NoteCardProps) {
  const attempt = useAttempt();
  const [showTagApplier, setShowTagApplier] = useState(false);
  const tagBtnRef = useRef<HTMLButtonElement>(null);
  const closeTagApplier = () => { setShowTagApplier(false); };
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFired = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const cancelLongPress = () => {
    if (longPressTimer.current !== null) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    cancelLongPress();
    if ((e.target as HTMLElement).closest('button, a, input') !== null) return;
    const touch = e.touches[0];
    // A second finger means a pinch, not a long press.
    if (touch === undefined || e.touches.length > 1) return;
    touchStart.current = { x: touch.clientX, y: touch.clientY };
    longPressFired.current = false;
    longPressTimer.current = setTimeout(() => {
      longPressFired.current = true;
      longPressTimer.current = null;
      onLongPress(note);
    }, LONG_PRESS_MS);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    if (touch === undefined || touchStart.current === null) return;
    const dx = touch.clientX - touchStart.current.x;
    const dy = touch.clientY - touchStart.current.y;
    if (Math.abs(dx) > LONG_PRESS_MOVE_TOLERANCE || Math.abs(dy) > LONG_PRESS_MOVE_TOLERANCE) {
      cancelLongPress();
    }
  };

  const handleTouchEnd = () => {
    cancelLongPress();
  };

  // Tasks can be ticked faster than they save. Apply each to the previous result;
  // toggling never moves another marker, so indexes into this body stay valid.
  const checkboxSave = useRef<Promise<NoteWithTags> | null>(null);
  const handleCheckboxToggle = async (_newBody: string, index: number) => {
    const save = saveCheckbox(note, checkboxSave.current, index, noteCommands.update);
    checkboxSave.current = save;
    try {
      await save;
      return true;
    } catch {
      window.alert('Could not update this checkbox. Refresh the note and try again.');
      return false;
    }
  };

  return (
    <div
      className={clsx(
        styles.card,
        note.pinned && styles.pinned,
        isSelected === true && styles.selected,
        showTagApplier && styles.tagOpen,
      )}
      data-note-id={note.id}
      role="button"
      aria-pressed={isSelected === true}
      tabIndex={0}
      onClick={(e) => {
        // Don't fire click after a long press
        if (longPressFired.current) return;
        // Don't open modal when clicking a link in preview mode
        const target = e.target as HTMLElement;
        if (target.tagName === 'A' || target.closest('a') !== null) return;
        onSelect(note, e);
      }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onContextMenu={(e) => {
        // Prevent browser context menu on long-press (mobile)
        if (longPressFired.current) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(note);
        }
      }}
    >
      <button
        type="button"
        className={styles.selectionCheck}
        aria-label={isSelected === true ? 'Selected' : 'Select note'}
        title={isSelected === true ? 'Deselect note' : 'Select note'}
        onClick={(e) => {
          e.stopPropagation();
          onSelectionToggle(note);
        }}
      >
        {isSelected === true ? (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <circle cx="10" cy="10" r="10" fill="#646cff" />
            <path d="M6 10l3 3 5-6" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <circle cx="10" cy="10" r="8.5" />
          </svg>
        )}
      </button>
      {!isMobile && (
        <div className={styles.topActions}>
          <button
            className={styles.iconButton}
            onClick={(e) => {
              e.stopPropagation();
              attempt(noteCommands.togglePin(note.id));
            }}
            aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
            title={note.pinned ? 'Unpin note' : 'Pin note'}
          >
            <Icon name="push_pin" className={note.pinned ? styles.filledIcon : ''} />
          </button>
        </div>
      )}
      {note.todoCompleted !== true && !note.trashed && note.tags.some(isTodoTag) && (
        <TodoCheck card id={note.id} label={note.title !== '' ? note.title : note.body.slice(0, 120)} />
      )}
      {note.title !== '' && <h3 className={styles.title}>{highlightText(note.title, searchQuery, substringSearch)}</h3>}
      {(() => {
        const previewImage = selectNotePreviewImage(note, note.body, showLinkPreviews, note.title);

        if (previewImage !== null && note.body.trim() === previewImage.url) {
          return (
            <div className={styles.body} data-testid="note-card-body">
              <NotePreviewImage previewImage={previewImage} />
            </div>
          );
        }

        return (
          <div className={styles.body} data-testid="note-card-body">
            {previewImage !== null && (
              <NotePreviewImage previewImage={previewImage} />
            )}
            <MarkdownPreview
              content={note.body}
              searchQuery={searchQuery}
              substringSearch={substringSearch}
              onCheckboxToggle={handleCheckboxToggle}
            />
          </div>
        );
      })()}
      {note.tags.length > 0 && (
        <div className={styles.tags}>
          {note.tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className={styles.tag}
              data-testid={`note-card-tag-${tag.name}`}
              aria-label={`Show notes tagged ${tag.name}`}
              onClick={(event) => {
                event.stopPropagation();
                onTagSelect?.(tag);
              }}
            >
              <Icon name={tagDisplayIcon(tag)} size={14} />
              {tag.name}
            </button>
          ))}
        </div>
      )}
      {reminder !== null && (
        <div
          className={clsx(
            styles.reminder,
            reminder.surfaced_at_utc_ms !== null &&
              reminder.acknowledged_at_utc_ms === null &&
              styles.unreadReminder,
          )}
        >
          <Icon name="notifications" size={15} />
          <time dateTime={new Date(reminder.due_at_utc_ms).toISOString()}>
            {formatReminderDateTime(reminder.due_at_utc_ms)}
          </time>
          {reminder.surfaced_at_utc_ms !== null && reminder.acknowledged_at_utc_ms === null && (
            <span className={styles.dueLabel}>Due</span>
          )}
        </div>
      )}
      <div className={clsx(styles.footer, !isMobile && styles.desktopFooter)}>
        <time className={styles.time}>
          {noteDateFormatter.format(new Date(note.updated_at.replace(' ', 'T') + 'Z'))}
        </time>
        {!isMobile && (
          <div className={styles.bottomActions}>
            <button
              ref={tagBtnRef}
              className={styles.iconButton}
              onClick={(e) => {
                e.stopPropagation();
                setShowTagApplier((v) => !v);
              }}
              aria-label="Label note"
              title="Label note"
            >
              <Icon name="label" />
            </button>
            {showTagApplier && (
              <TagApplier
                noteIds={[note.id]}
                appliedTags={note.tags}
                allTags={allTags}
                onAddTag={(_, name) => noteCommands.addTag(note.id, name)}
                onRemoveTag={(_, name) => noteCommands.removeTag(note.id, name)}
                onClose={closeTagApplier}
                anchorRef={tagBtnRef}
              />
            )}
            <NoteActions
              note={note}
              className={styles.inlineActions}
              buttonClassName={styles.iconButton}
              filledIconClassName={styles.filledIcon}
              noteCommands={noteCommands}
              {...(isTrashView !== undefined ? { isTrashView } : {})}
            />
          </div>
        )}
      </div>
    </div>
  );
});

async function saveCheckbox(
  shown: NoteWithTags,
  previous: Promise<NoteWithTags> | null,
  index: number,
  update: NoteCommands['update'],
) {
  // A failed save already reported itself. Carry on from what the card shows.
  const saved = await previous?.catch(() => null) ?? null;
  const note = saved !== null && (saved.revision ?? 0) > (shown.revision ?? 0) ? saved : shown;
  const mark = note.body[index + 1] === ' ' ? 'x' : ' ';
  const body = `${note.body.slice(0, index)}[${mark}]${note.body.slice(index + 3)}`;
  return update({ id: note.id, body, revision: note.revision });
}

function NotePreviewImage({ previewImage }: { previewImage: SelectedPreviewImage }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;

  const hasIntrinsicSize = previewImage.width !== null && previewImage.height !== null;
  const aspectRatio = hasIntrinsicSize
    ? `${String(previewImage.width)} / ${String(previewImage.height)}`
    : DEFAULT_PREVIEW_ASPECT_RATIO;

  return (
    <div className={styles.previewImageFrame} style={{ aspectRatio }}>
      <img
        src={previewImage.url}
        alt={previewImage.alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => { setFailed(true); }}
      />
    </div>
  );
}
