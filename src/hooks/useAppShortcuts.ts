import { useEffect, type RefObject } from 'react';
import type { FilterType } from '../components/Sidebar.tsx';

function isTextEntryTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName;
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || target.isContentEditable;
}

interface UseSearchFocusShortcutOptions {
  searchInputRef: RefObject<HTMLInputElement | null>;
  isNoteModalOpen: () => boolean;
  showSettings: boolean;
}

export function useSearchFocusShortcut({ searchInputRef, isNoteModalOpen, showSettings }: UseSearchFocusShortcutOptions) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      // Offscreen notes are not in the page, so the browser's find cannot see
      // them. Send find to note search, but leave it alone while editing text
      // or inside a dialog, where the browser's find is still useful.
      if (e.key.toLowerCase() !== 'f' || e.shiftKey) return;
      if (isTextEntryTarget(e.target) || isNoteModalOpen() || showSettings) return;
      const input = searchInputRef.current;
      if (input === null) return;
      e.preventDefault();
      input.focus();
      input.select();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isNoteModalOpen, searchInputRef, showSettings]);
}

interface UseQuickCaptureShortcutOptions {
  clearSelection: () => void;
  quickAddRef: RefObject<HTMLTextAreaElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  isNoteModalOpen: () => boolean;
  navigateToFilter: (filter: FilterType) => void;
  setSearchQuery: (query: string) => void;
  showSettings: boolean;
}

export function useQuickCaptureShortcut({
  clearSelection,
  quickAddRef,
  searchInputRef,
  isNoteModalOpen,
  navigateToFilter,
  setSearchQuery,
  showSettings,
}: UseQuickCaptureShortcutOptions) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'n') return;
      if (isNoteModalOpen() || showSettings) return;
      if (
        isTextEntryTarget(e.target) &&
        e.target !== searchInputRef.current &&
        e.target !== quickAddRef.current
      ) {
        return;
      }

      e.preventDefault();
      navigateToFilter({ type: 'all' });
      setSearchQuery('');
      clearSelection();
      window.setTimeout(() => {
        quickAddRef.current?.focus();
      }, 0);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    clearSelection,
    navigateToFilter,
    quickAddRef,
    searchInputRef,
    isNoteModalOpen,
    setSearchQuery,
    showSettings,
  ]);
}
