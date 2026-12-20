import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupNotes } from '../note-groups.ts';
import { NoteGrid } from '../NoteGrid.tsx';
import { toNoteId, type NoteWithTags } from '../../db/types.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setWindowScroll(0);
});

// The test DOM has no layout to scroll, so set the scroll position directly and
// move elements up the viewport as a browser would.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -window.scrollY, 1000, 0));
});

function setWindowScroll(top: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: top });
  Object.defineProperty(window, 'pageYOffset', { configurable: true, value: top });
}

function makeNote(id: string): NoteWithTags {
  return {
    id: toNoteId(id), title: '', body: `Note ${id}`,
    pinned: false, archived: false, trashed: false, has_links: false,
    created_at: '2026-09-24 12:00:00', updated_at: '2026-09-24 12:00:00',
    tags: [], link_metadata: [],
  };
}

function renderGrid(size: number) {
  const commands = {
    copy: vi.fn(), update: vi.fn(), delete: vi.fn(), togglePin: vi.fn(), archiveOrRestore: vi.fn(), addTag: vi.fn(), removeTag: vi.fn(),
  };
  const grid = (notes: NoteWithTags[]) => (
    <NoteGrid
      groups={groupNotes(notes)} onToggleSight={vi.fn()} remindersByNoteId={new Map()} allTags={[]} onSelect={vi.fn()} noteCommands={commands}
      selectedNoteIds={new Set()} onBulkSelect={vi.fn()} onClearSelection={vi.fn()}
      showLinkPreviews={false} isMobile={false}
    />
  );
  const notes = Array.from({ length: size }, (_, index) => makeNote(String(index)));
  const rendered = render(grid(notes));
  return {
    prepend: async (note: NoteWithTags) => {
      await act(async () => {
        rendered.rerender(grid([note, ...notes]));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

const mountedIds = () => Array.from(document.querySelectorAll('[data-note-id]'), (card) => card.getAttribute('data-note-id'));

async function scrollWindowTo(top: number) {
  await act(async () => {
    setWindowScroll(top);
    window.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('virtualized note grid', () => {
  it('mounts cards near the viewport as the page scrolls', async () => {
    renderGrid(200);
    expect(mountedIds()).toContain('0');
    expect(mountedIds().length).toBeLessThan(20);

    // Cards are estimated at 150px with 16px gaps, so card 100 starts at 16,600px.
    await scrollWindowTo(16_600);
    expect(mountedIds()).toContain('100');
    expect(mountedIds()).not.toContain('0');
    expect(mountedIds().length).toBeLessThan(20);
  });

  it('keeps the focused card mounted after it scrolls away', async () => {
    renderGrid(200);
    const first = document.querySelector<HTMLElement>('[data-note-id="0"]');
    if (first === null) throw new Error('Missing first card');
    act(() => { first.focus(); });

    await scrollWindowTo(16_600);
    expect(mountedIds()).toContain('100');
    expect(mountedIds()).toContain('0');
    expect(document.activeElement).toBe(first);
  });

  it('moves only the later cards in a lane when a card grows', async () => {
    const observers: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      private readonly entry: { callback: ResizeObserverCallback; targets: Set<Element> };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: new Set() };
        observers.push(this.entry);
      }
      observe(target: Element) { this.entry.targets.add(target); }
      unobserve(target: Element) { this.entry.targets.delete(target); }
      disconnect() { this.entry.targets.clear(); }
    });
    renderGrid(20);
    const item = (id: string) => document.querySelector(`[data-note-id="${id}"]`)?.parentElement ?? null;
    const offsetOf = (id: string) => item(id)?.style.transform;
    expect([offsetOf('0'), offsetOf('1'), offsetOf('2')]).toEqual(['translateY(0px)', 'translateY(166px)', 'translateY(332px)']);

    const grown = item('1');
    if (grown === null) throw new Error('Missing card');
    const observer = observers.find((entry) => entry.targets.has(grown));
    if (observer === undefined) throw new Error('Card is not observed');
    await act(async () => {
      observer.callback([{ target: grown, borderBoxSize: [{ blockSize: 350, inlineSize: 300 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect([offsetOf('0'), offsetOf('1'), offsetOf('2')]).toEqual(['translateY(0px)', 'translateY(166px)', 'translateY(532px)']);
  });

  it('fits as many lanes as the width allows and refits on resize', async () => {
    let gridWidth = 1000;
    // The lane probe is 25ch wide; call that 200px here.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.className.includes('laneProbe') ? 200 : gridWidth;
    });
    renderGrid(40);
    const laneCount = () => new Set(Array.from(document.querySelectorAll('[data-lane]'), (item) => item.getAttribute('data-lane'))).size;
    const lanesInOrder = () => Array.from(document.querySelectorAll('[data-lane]'), (item) => item.getAttribute('data-lane')).slice(0, 8);
    // (1000 + 16) / (200 + 16) fits four lanes, filled left to right.
    expect(laneCount()).toBe(4);
    expect(lanesInOrder()).toEqual(['0', '1', '2', '3', '0', '1', '2', '3']);

    gridWidth = 500;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(laneCount()).toBe(2);
    expect(lanesInOrder()).toEqual(['0', '1', '0', '1', '0', '1', '0', '1']);
  });

  it('keeps cards flowing left to right when a note is added at the top', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.className.includes('laneProbe') ? 200 : 1000;
    });
    const grid = renderGrid(40);
    await grid.prepend(makeNote('new'));
    const items = Array.from(document.querySelectorAll('[data-lane]'), (item) => [
      item.querySelector('[data-note-id]')?.getAttribute('data-note-id'),
      item.getAttribute('data-lane'),
    ]);
    expect(items.slice(0, 6)).toEqual([['new', '0'], ['0', '1'], ['1', '2'], ['2', '3'], ['3', '0'], ['4', '1']]);
  });
});
