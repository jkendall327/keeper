import { useCallback, useEffect, useRef, useState } from 'react';

/** Show a value such as "Copied" briefly, then go back to `initial`. */
export function useTransientState<T>(initial: T, durationMs: number) {
  const [value, setValue] = useState(initial);
  const timer = useRef<number | undefined>(undefined);
  const initialRef = useRef(initial);

  const show = useCallback((next: T) => {
    window.clearTimeout(timer.current);
    setValue(next);
    timer.current = window.setTimeout(() => { setValue(initialRef.current); }, durationMs);
  }, [durationMs]);

  useEffect(() => () => { window.clearTimeout(timer.current); }, []);

  return [value, show] as const;
}
