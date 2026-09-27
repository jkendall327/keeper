import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { CreateNoteInput } from '../db/types.ts';
import styles from './QuickAdd.module.css';

interface QuickAddProps {
  autoFocus: boolean;
  onCreate: (input: CreateNoteInput) => Promise<void>;
}

export const QuickAdd = forwardRef<HTMLTextAreaElement, QuickAddProps>(
  function QuickAdd({ autoFocus, onCreate }, ref) {
    const [body, setBody] = useState('');
    const bodyRef = useRef('');
    const [saveFailed, setSaveFailed] = useState(false);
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
      const draft = bodyRef.current;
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
      <div className={styles.container}>
        <textarea
          ref={textareaRef}
          className={styles.input}
          placeholder="Take a note..."
          value={body}
          onChange={(e) => { changeBody(e.target.value); }}
          onBlur={() => { void save(); }}
          onKeyDown={handleKeyDown}
          rows={1}
          autoFocus={autoFocus}
        />
        {saveFailed && <p role="alert">Could not save note. Your text is still here.</p>}
      </div>
    );
  },
);
