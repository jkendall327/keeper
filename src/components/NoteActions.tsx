import { useContext } from 'react';
import { ToastContext } from '../hooks/toast.ts';
import { useAttempt } from '../hooks/useAttempt.ts';
import { useTransientState } from '../hooks/useTransientState.ts';
import type { NoteWithTags } from '../db/types.ts';
import { SightButton } from './InSight.tsx';
import { Icon } from './Icon.tsx';
import type { NoteCommands } from './note-commands.ts';

interface NoteActionsProps {
  note: NoteWithTags;
  className: string;
  buttonClassName?: string;
  filledIconClassName?: string;
  copyText?: string;
  includePin?: boolean;
  noteCommands: NoteCommands;
  isTrashView?: boolean;
  onArchive?: () => Promise<void>;
  onDelete?: () => Promise<void>;
  onPin?: () => Promise<void>;
}

export function NoteActions({
  note,
  className,
  buttonClassName,
  filledIconClassName,
  copyText,
  includePin = false,
  noteCommands,
  isTrashView,
  onArchive,
  onDelete,
  onPin,
}: NoteActionsProps) {
  const attempt = useAttempt();
  const notify = useContext(ToastContext);
  const [copied, showCopied] = useTransientState(false, 1500);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(copyText ?? note.body);
      showCopied(true);
    } catch {
      notify({ message: 'Couldn’t copy note.', error: true });
    }
  };

  const handleArchive = async () => {
    if (onArchive !== undefined) {
      await onArchive();
      return;
    }
    await noteCommands.archiveOrRestore(note.id);
  };

  const handleDelete = async () => {
    if (onDelete !== undefined) {
      await onDelete();
      return;
    }
    await noteCommands.delete(note.id);
  };

  const handlePin = async () => {
    if (onPin !== undefined) {
      await onPin();
      return;
    }
    await noteCommands.togglePin(note.id);
  };

  return (
    <div className={className}>
      <button
        className={buttonClassName}
        onClick={(e) => {
          e.stopPropagation();
          void handleCopy();
        }}
        aria-label="Copy note"
        title={copied ? 'Copied' : 'Copy note'}
      >
        <Icon name={copied ? 'check' : 'content_copy'} />
      </button>
      <button
        className={buttonClassName}
        onClick={(e) => {
          e.stopPropagation();
          attempt(handleArchive());
        }}
        aria-label={isTrashView === true ? 'Restore note' : note.archived ? 'Unarchive note' : 'Archive note'}
        title={isTrashView === true ? 'Restore note' : note.archived ? 'Unarchive note' : 'Archive note'}
      >
        <Icon name={isTrashView === true ? 'restore_from_trash' : note.archived ? 'unarchive' : 'archive'} />
      </button>
      <button
        className={buttonClassName}
        onClick={(e) => {
          e.stopPropagation();
          attempt(handleDelete());
        }}
        aria-label="Delete note"
        title="Delete note"
      >
        <Icon name="delete" />
      </button>
      {!note.trashed && !note.archived && <SightButton id={note.id} className={buttonClassName} />}
      {includePin && (
        <button
          className={buttonClassName}
          onClick={(e) => {
            e.stopPropagation();
            attempt(handlePin());
          }}
          aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
          title={note.pinned ? 'Unpin note' : 'Pin note'}
        >
          <Icon name="push_pin" className={note.pinned ? filledIconClassName ?? '' : ''} />
        </button>
      )}
    </div>
  );
}
