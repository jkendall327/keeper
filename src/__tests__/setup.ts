import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// The default of one second is too short when every core is busy. A passing wait
// still ends as soon as its condition holds; keep this below testTimeout.
configure({ asyncUtilTimeout: 8000 });

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom exposes inert observers but never delivers layout intersections.
// Exercise the browser-without-observers fallback in general UI tests; the
// visibility tests install observers with explicitly driven entries.
Object.defineProperty(globalThis, 'IntersectionObserver', { value: undefined, configurable: true, writable: true });
Object.defineProperty(globalThis, 'ResizeObserver', { value: undefined, configurable: true, writable: true });

// Stub EventSource for jsdom (used by query invalidation SSE)
if (typeof globalThis.EventSource === 'undefined') {
  globalThis.EventSource = class EventSource {
    close() { /* noop stub for jsdom */ }
    addEventListener(_type: string, _listener: unknown) { /* noop stub for jsdom */ }
  } as unknown as typeof globalThis.EventSource;
}

// Cleanup after each test
afterEach(() => {
  cleanup();
});
