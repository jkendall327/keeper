import { useEffect, useEffectEvent, useRef } from 'react';

/** Takes focus while a dialog is open, closes it on Escape and then returns focus to its opener. */
export function useDialogDismiss<T extends HTMLElement>(onClose: () => void) {
  const dialogRef = useRef<T>(null);
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    onClose();
  });

  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    const listener = (event: KeyboardEvent) => { handleKeyDown(event); };
    document.addEventListener('keydown', listener);
    return () => {
      document.removeEventListener('keydown', listener);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return dialogRef;
}
