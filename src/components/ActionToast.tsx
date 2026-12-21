import { useEffect, useState } from 'react';
import type { Toast } from '../hooks/toast.ts';
import styles from './ActionToast.module.css';

export function ActionToast({ toast, dismiss }: { toast: Toast; dismiss: () => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const error = failed || toast.error === true;

  useEffect(() => {
    if (hovered || focused || pending || error) return;
    const timer = window.setTimeout(dismiss, 8000);
    return () => { window.clearTimeout(timer); };
  }, [dismiss, hovered, focused, pending, error]);

  async function undo() {
    if (pending || toast.undo === undefined) return;
    setPending(true);
    try {
      await toast.undo();
      dismiss();
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <div className={styles.notice} role={error ? 'alert' : 'status'}
      onMouseEnter={() => { setHovered(true); }} onMouseLeave={() => { setHovered(false); }}
      onFocus={() => { setFocused(true); }} onBlur={() => { setFocused(false); }}>
      <span>{failed ? 'Couldn’t undo this action.' : toast.message}</span>
      {toast.undo !== undefined && !error && (
        <button type="button" disabled={pending} onClick={() => { void undo(); }}>Undo</button>
      )}
      {error && <button type="button" onClick={dismiss}>Dismiss</button>}
    </div>
  );
}
