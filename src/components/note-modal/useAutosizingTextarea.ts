import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';

export function useAutosizingTextarea(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  value: string,
) {
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) return;

    // Collapsing the field to measure it can shorten whatever scrolls around it
    // (the whole editor on phones), which would send a long note back to the top.
    const scrolled: [Element, number][] = [];
    for (let element: Element | null = textarea; element !== null; element = element.parentElement) {
      if (element.scrollTop > 0) scrolled.push([element, element.scrollTop]);
    }
    textarea.style.height = 'auto';
    textarea.style.height = `${String(textarea.scrollHeight)}px`;
    textarea.style.overflowY = textarea.scrollHeight > textarea.clientHeight + 1 ? 'auto' : 'hidden';
    for (const [element, top] of scrolled) element.scrollTop = top;
  }, [textareaRef, value]);
}
