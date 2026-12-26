import { useState } from 'react';
import { clsx } from 'clsx';
import { useTransientState } from '../hooks/useTransientState.ts';
import type { NoteWithTags } from '../db/types.ts';
import { extractUrls } from '../db/url-detect.ts';
import { useDialogDismiss } from '../hooks/useDialogDismiss.ts';
import styles from './ExportModal.module.css';

type Mode = 'text' | 'urls';

interface ExportModalProps {
  notes: NoteWithTags[];
  deletesPermanently: boolean;
  onClose: () => void;
  onDelete: () => void;
}

function isOnlyLinks({ title, body }: NoteWithTags) {
  const urls = new Set(extractUrls(body));
  return title === '' && body.split(/\s+/).every(word => word === '' || urls.has(word));
}

export function ExportModal({ notes, deletesPermanently, onClose, onDelete }: ExportModalProps) {
  const dialogRef = useDialogDismiss<HTMLDivElement>(onClose);
  const [mode, setMode] = useState<Mode>('text');
  const [sorted, setSorted] = useState(false);
  const [copyResult, showCopyResult] = useTransientState<'copied' | 'failed' | null>(null, 2000);
  const [separator, setSeparator] = useState<'\n' | '\n\n'>('\n');
  const [exported, setExported] = useState<Partial<Record<Mode, NoteWithTags[]>>>({});
  // Notes can change while the dialog is open, which makes an earlier export stale.
  const isExported = (kind: Mode) => notes.length > 0 &&
    exported[kind]?.length === notes.length && notes.every((note, index) => {
      const copy = exported[kind]?.[index];
      return copy?.id === note.id && copy.title === note.title && copy.body === note.body;
    });
  // Exporting links leaves any other text behind, so only then is deleting safe.
  const canDelete = isExported('text') || (isExported('urls') && notes.every(isOnlyLinks));

  const textOutput = notes.map((n) => n.body).join(separator);

  const allUrls = notes.flatMap((n) => extractUrls(n.body));
  const uniqueUrls = [...new Set(allUrls)];
  if (sorted) uniqueUrls.sort();
  const urlOutput = uniqueUrls.join('\n');

  const output = mode === 'text' ? textOutput : urlOutput;

  const copied = copyResult === 'copied';
  const copyFailed = copyResult === 'failed';
  const deleteLabel = deletesPermanently
    ? `Permanently delete ${notes.length === 1 ? 'this note' : `these ${String(notes.length)} notes`}`
    : `Move ${notes.length === 1 ? 'this note' : `these ${String(notes.length)} notes`} to trash`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(output);
      showCopyResult('copied');
      setExported({ ...exported, [mode]: notes });
    } catch {
      showCopyResult('failed');
    }
  };

  const handleDownload = () => {
    const blob = new Blob([output], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = mode === 'text' ? 'notes.txt' : 'urls.txt';
    a.click();
    URL.revokeObjectURL(url);
    setExported({ ...exported, [mode]: notes });
  };

  const handleBurn = () => {
    if (!canDelete) return;
    onClose();
    onDelete();
  };

  return (
    <div className={styles.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} className={styles.modal} role="dialog" aria-label="Export notes">
        <div className={styles.tabs}>
          <button
            className={clsx(styles.tab, mode === 'text' && styles.tabActive)}
            onClick={() => { setMode('text'); }}
          >
            Text
          </button>
          <button
            className={clsx(styles.tab, mode === 'urls' && styles.tabActive)}
            onClick={() => { setMode('urls'); }}
          >
            URLs
          </button>
        </div>

        {mode === 'text' && (
          <div className={styles.separatorToggle} role="radiogroup" aria-label="Note separator">
            <label>
              <input
                type="radio"
                name="separator"
                checked={separator === '\n'}
                onChange={() => { setSeparator('\n'); }}
              />
              Compact
            </label>
            <label>
              <input
                type="radio"
                name="separator"
                checked={separator === '\n\n'}
                onChange={() => { setSeparator('\n\n'); }}
              />
              Spaced
            </label>
          </div>
        )}

        {mode === 'urls' && (
          <label className={styles.sortToggle}>
            <input
              type="checkbox"
              checked={sorted}
              onChange={(e) => { setSorted(e.target.checked); }}
            />
            Sort alphabetically
          </label>
        )}

        <textarea
          className={styles.preview}
          readOnly
          aria-label="Export preview"
          value={output}
        />

        <div className={styles.actions}>
          <button className={clsx(styles.actionButton, styles.copyButton)} onClick={() => { void handleCopy(); }}>
            {copied && isExported(mode) ? 'Copied!' : copyFailed ? 'Copy failed' : 'Copy to clipboard'}
          </button>
          <button className={styles.actionButton} onClick={handleDownload}>
            Download .txt
          </button>
          {canDelete && (
            <button className={clsx(styles.actionButton, styles.burnButton)} onClick={handleBurn}>
              {deleteLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
