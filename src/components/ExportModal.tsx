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

export function ExportModal({ notes, deletesPermanently, onClose, onDelete }: ExportModalProps) {
  const dialogRef = useDialogDismiss<HTMLDivElement>(onClose);
  const [mode, setMode] = useState<Mode>('text');
  const [sorted, setSorted] = useState(false);
  const [copyResult, showCopyResult] = useTransientState<'copied' | 'failed' | null>(null, 2000);
  const [separator, setSeparator] = useState<'\n' | '\n\n'>('\n');
  const [exportedNotes, setExportedNotes] = useState<NoteWithTags[] | null>(null);
  const exportCompleted = exportedNotes !== null && notes.length > 0 &&
    exportedNotes.length === notes.length && notes.every((note, index) => {
      const exported = exportedNotes[index];
      return exported?.id === note.id && exported.title === note.title && exported.body === note.body;
    });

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
      setExportedNotes(notes);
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
    setExportedNotes(notes);
  };

  const handleBurn = () => {
    if (!exportCompleted) return;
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
            {copied && exportCompleted ? 'Copied!' : copyFailed ? 'Copy failed' : 'Copy to clipboard'}
          </button>
          <button className={styles.actionButton} onClick={handleDownload}>
            Download .txt
          </button>
          {exportCompleted && (
            <button className={clsx(styles.actionButton, styles.burnButton)} onClick={handleBurn}>
              {deleteLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
