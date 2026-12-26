import { useContext } from 'react';
import { ToastContext } from './toast.ts';

/** Runs a change from a button that has no place of its own to report a failure. */
export function useAttempt() {
  const notify = useContext(ToastContext);
  return (change: Promise<unknown>) => {
    change.catch(() => {
      notify({ message: 'Couldn’t save changes.', error: true });
    });
  };
}
