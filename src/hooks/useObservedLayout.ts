import { useSyncExternalStore } from 'react';

// Layout values above or around an element change when the page reflows, not only
// when the element itself resizes, so watch the document body as well.
function subscribeToLayout(element: HTMLElement | null, onChange: () => void) {
  window.addEventListener('resize', onChange);
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onChange);
  observer?.observe(document.body);
  if (element !== null) observer?.observe(element);
  return () => {
    window.removeEventListener('resize', onChange);
    observer?.disconnect();
  };
}

export function useElementWidth(element: HTMLElement | null): number {
  return useSyncExternalStore(
    (onChange) => subscribeToLayout(element, onChange),
    () => element?.clientWidth ?? 0,
  );
}

/** The element's distance from the top of the document, unaffected by scrolling. */
export function useDocumentTop(element: HTMLElement | null): number {
  return useSyncExternalStore(
    (onChange) => subscribeToLayout(element, onChange),
    () => element === null ? 0 : Math.round(element.getBoundingClientRect().top + window.scrollY),
  );
}
