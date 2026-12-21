import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { NoteDraft } from '../db/db-client.ts';
import { useDraftImages } from '../hooks/useDraftImages.ts';
import { clipboardImages } from '../utils/clipboard-images.ts';
import { Icon } from './Icon.tsx';
import { ImagePicker } from './ImagePicker.tsx';
import styles from './QuickAdd.module.css';

interface QuickAddProps {
  autoFocus: boolean;
  todo?: boolean;
  isMobile: boolean;
  onCreate: (input: NoteDraft) => Promise<void>;
}

export const QuickAdd = forwardRef<HTMLTextAreaElement, QuickAddProps>(
  function QuickAdd({ todo = false, autoFocus, isMobile, onCreate }, ref) {
    const [body, setBody] = useState('');
    const bodyRef = useRef('');
    const [saveFailed, setSaveFailed] = useState(false);
    const attachments = useDraftImages();
    const [uploading, setUploading] = useState(false);
    const hasImages = attachments.images.length > 0;
    // Keep the draft accessible when rotating a phone into landscape.
    const showPicker = isMobile || hasImages;
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(ref, () => {
      if (textareaRef.current === null) {
        throw new Error('QuickAdd textarea is not mounted');
      }
      return textareaRef.current;
    }, []);

    const changeBody = (value: string) => {
      bodyRef.current = value;
      setBody(value);
    };

    const save = async () => {
      if (uploading) return;
      const draft = bodyRef.current;
      if (hasImages) {
        setUploading(true);
        setSaveFailed(false);
        textareaRef.current?.blur();
        try {
          await onCreate(attachments.withCaption(draft));
          changeBody('');
          attachments.clear();
        } catch {
          setSaveFailed(true);
        } finally {
          setUploading(false);
        }
        return;
      }
      const trimmed = draft.trim();
      if (trimmed === '') return;
      changeBody('');
      setSaveFailed(false);
      // Blur before awaiting so a completed save cannot submit a newer draft.
      textareaRef.current?.blur();
      try {
        await onCreate({ body: trimmed });
      } catch {
        const current = bodyRef.current;
        changeBody(current === '' ? draft : `${draft}\n${current}`);
        setSaveFailed(true);
      }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        void save();
      }
    };

    return (
      <div className={styles.container} data-picker={showPicker}>
        {showPicker && <ImagePicker draft={attachments} disabled={uploading} onPick={attachments.attach} />}
        <textarea
          ref={textareaRef}
          className={styles.input}
          placeholder={todo ? "Add a TODO..." : "Take a note..."}
          spellCheck
          value={body}
          onChange={(e) => { changeBody(e.target.value); }}
          readOnly={uploading}
          onPaste={event => {
            if (!showPicker || uploading) return;
            const files = clipboardImages(event.clipboardData);
            if (files.length === 0) return;
            event.preventDefault();
            attachments.attach(files);
          }}
          onBlur={event => {
            if (hasImages) return;
            if (event.relatedTarget instanceof Node && event.currentTarget.parentElement?.contains(event.relatedTarget) === true) return;
            void save();
          }}
          onKeyDown={handleKeyDown}
          rows={1}
          autoFocus={autoFocus}
        />
        {showPicker && (
          <button type="button" aria-label="Save note" disabled={uploading || (!hasImages && body.trim() === '')}
            onMouseDown={event => { event.preventDefault(); }} onClick={() => { void save(); }}>
            <Icon name={uploading ? 'hourglass_empty' : 'arrow_upward'} size={22} />
          </button>
        )}
        {attachments.error !== '' && <p role="alert">{attachments.error}</p>}
        {saveFailed && <p role="alert">{hasImages ? 'Could not save note. Try again.' : 'Could not save note. Your text is still here.'}</p>}
      </div>
    );
  },
);
