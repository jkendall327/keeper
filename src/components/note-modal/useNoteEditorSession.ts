import { useEffect, useReducer, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import { RevisionConflict, tagOptions, type NoteWithTags, type Tag } from '../../db/types.ts';
import { usePopularTagSuggestions } from '../../hooks/useKeeperQuery.ts';
import type { NoteCommands } from '../note-commands.ts';

interface UseNoteEditorSessionOptions {
  note: NoteWithTags;
  allTags: Tag[];
  noteCommands: NoteCommands;
  onClose: () => void;
  /** Tells the host about unsaved work, so a refresh cannot close the editor under it. */
  onDraftChange: (unsaved: boolean) => void;
}

interface NoteEditorSessionState {
  title: string;
  body: string;
  tagInput: string;
  pendingTagNames: string[];
  showSuggestions: boolean;
}

type NoteEditorSessionAction =
  | { type: 'patchTitle'; title: string }
  | { type: 'patchBody'; body: string }
  | { type: 'setTagInput'; tagInput: string }
  | { type: 'stageTag'; tagName: string; existingTagNames: Set<string> }
  | { type: 'removePendingTag'; tagName: string }
  | { type: 'clearProspectiveTags' }
  | { type: 'showSuggestions'; show: boolean };

function initialState(note: NoteWithTags): NoteEditorSessionState {
  return {
    title: note.title,
    body: note.body,
    tagInput: '',
    pendingTagNames: [],
    showSuggestions: false,
  };
}

function noteEditorSessionReducer(
  state: NoteEditorSessionState,
  action: NoteEditorSessionAction,
): NoteEditorSessionState {
  switch (action.type) {
    case 'patchTitle':
      return { ...state, title: action.title };
    case 'patchBody':
      return { ...state, body: action.body };
    case 'setTagInput':
      return { ...state, tagInput: action.tagInput, showSuggestions: true };
    case 'stageTag': {
      const trimmed = action.tagName.trim();
      if (
        trimmed === '' ||
        action.existingTagNames.has(trimmed) ||
        state.pendingTagNames.includes(trimmed)
      ) {
        return state;
      }
      return {
        ...state,
        tagInput: '',
        pendingTagNames: [...state.pendingTagNames, trimmed],
        showSuggestions: false,
      };
    }
    case 'removePendingTag':
      return {
        ...state,
        pendingTagNames: state.pendingTagNames.filter((tagName) => tagName !== action.tagName),
      };
    case 'clearProspectiveTags':
      return {
        ...state,
        tagInput: '',
        pendingTagNames: [],
        showSuggestions: false,
      };
    case 'showSuggestions':
      return { ...state, showSuggestions: action.show };
  }
}

export function useNoteEditorSession({
  note,
  allTags,
  noteCommands,
  onClose,
  onDraftChange,
}: UseNoteEditorSessionOptions) {
  const [state, baseDispatch] = useReducer(noteEditorSessionReducer, note, initialState);
  const stateRef = useRef(state);
  // A live refresh can replace props while the editor still holds an older draft.
  const baseline = useRef(note);
  const [conflict, setConflict] = useState<RevisionConflict | null>(null);
  const [saveError, setSaveError] = useState(false);
  const writing = useRef<Promise<boolean> | null>(null);
  const copying = useRef(false);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagBlurTimeoutRef = useRef<number | null>(null);

  const dispatch = (action: NoteEditorSessionAction) => {
    stateRef.current = noteEditorSessionReducer(stateRef.current, action);
    baseDispatch(action);
    if (action.type !== 'showSuggestions' && action.type !== 'clearProspectiveTags') onDraftChange(true);
  };

  const existingTagNames = () => new Set(note.tags.map((tag) => tag.name));

  const clearTagBlurTimeout = () => {
    if (tagBlurTimeoutRef.current !== null) {
      window.clearTimeout(tagBlurTimeoutRef.current);
      tagBlurTimeoutRef.current = null;
    }
  };

  const stageTag = (name: string) => {
    dispatch({ type: 'stageTag', tagName: name, existingTagNames: existingTagNames() });
  };

  const prospectiveTagNames = () => {
    const currentState = stateRef.current;
    const names = [...currentState.pendingTagNames];
    const trimmedInput = currentState.tagInput.trim();
    if (
      trimmedInput !== '' &&
      !note.tags.some((tag) => tag.name === trimmedInput) &&
      !names.includes(trimmedInput)
    ) {
      names.push(trimmedInput);
    }
    return names;
  };

  const commitProspectiveTags = async () => {
    clearTagBlurTimeout();
    const tagNames = prospectiveTagNames();
    for (const tagName of tagNames) {
      await noteCommands.addTag(note.id, tagName);
    }
    dispatch({ type: 'clearProspectiveTags' });
  };

  const commitNonEmptyTextChanges = async (): Promise<boolean> => {
    // Several callers can wait on one save, so check again after waking up.
    while (writing.current !== null) {
      if (!await writing.current) return false;
    }
    const current = stateRef.current;
    const body = current.body.trimEnd();
    const original = baseline.current;
    if (body.trim() === '') return true;
    // Trimming alone is not an edit, so opening a note never rewrites it.
    if (current.title === original.title && (current.body === original.body || body === original.body)) {
      if (prospectiveTagNames().length === 0) onDraftChange(false);
      return true;
    }
    const save = async () => {
      try {
        baseline.current = await noteCommands.update({
          id: original.id, title: current.title, body, revision: original.revision,
        });
        setSaveError(false);
        setConflict(null);
        const latest = stateRef.current;
        if (latest.title === current.title && latest.body === current.body && prospectiveTagNames().length === 0) {
          onDraftChange(false);
        }
        return true;
      } catch (error) {
        if (error instanceof RevisionConflict) setConflict(error);
        else setSaveError(true);
        return false;
      } finally {
        writing.current = null;
      }
    };
    writing.current = save();
    return writing.current;
  };

  const commitNonEmpty = async ({ includeTags }: { includeTags: boolean }) => {
    if (!await commitNonEmptyTextChanges()) return false;
    if (includeTags) await commitProspectiveTags();
    return true;
  };

  // Report a failure in the editor instead of leaving a button that did nothing.
  const attempt = async (action: () => Promise<void>) => {
    setSaveError(false);
    try {
      await action();
    } catch {
      setSaveError(true);
    }
  };

  const saveCopy = async () => {
    if (copying.current) return;
    copying.current = true;
    const current = stateRef.current;
    try {
      await noteCommands.copy({ title: current.title, body: current.body,
        initialTagNames: [...note.tags.map(tag => tag.name), ...prospectiveTagNames()] });
      onClose();
    } catch {
      setSaveError(true);
      copying.current = false;
    }
  };

  const commit = async (): Promise<boolean> => {
    clearTagBlurTimeout();
    const trimmedBody = stateRef.current.body.trimEnd();
    if (trimmedBody.trim() === '') {
      const result = await noteCommands.delete(note.id);
      return result !== false;
    }
    return commitNonEmpty({ includeTags: true });
  };

  const close = () => attempt(async () => {
    if (await commit()) onClose();
  });

  const archiveAndClose = () => attempt(async () => {
    clearTagBlurTimeout();
    if (!note.trashed && stateRef.current.body.trim() === '') {
      const result = await noteCommands.delete(note.id);
      if (result === false) return;
      onClose();
      return;
    }
    if (!await commitNonEmpty({ includeTags: true })) return;
    await noteCommands.archiveOrRestore(note.id);
    onClose();
  });

  const deleteAndClose = () => attempt(async () => {
    clearTagBlurTimeout();
    // Undo and Trash should bring back the latest text, as archiving does.
    if (!note.trashed && !await commitNonEmpty({ includeTags: true })) return;
    const result = await noteCommands.delete(note.id);
    if (result === false) return;
    onClose();
  });

  const pin = () => attempt(async () => {
    if (!await commitNonEmpty({ includeTags: false })) return;
    await noteCommands.togglePin(note.id);
  });

  const removeExistingTag = (tagName: string) => attempt(async () => {
    if (!await commitNonEmptyTextChanges()) return;
    await noteCommands.removeTag(note.id, tagName);
  });

  const handleTagInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    dispatch({ type: 'setTagInput', tagInput: e.target.value });
  };

  const handleTagInputBlur = () => {
    tagBlurTimeoutRef.current = window.setTimeout(() => {
      stageTag(stateRef.current.tagInput);
      dispatch({ type: 'showSuggestions', show: false });
      tagBlurTimeoutRef.current = null;
    }, 150);
  };

  const handleTagKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      stageTag(stateRef.current.tagInput);
    }
  };

  useEffect(() => () => {
    if (tagBlurTimeoutRef.current !== null) {
      window.clearTimeout(tagBlurTimeoutRef.current);
      tagBlurTimeoutRef.current = null;
    }
  }, []);

  const noteTagNames = new Set([
    ...note.tags.map((tag) => tag.name),
    ...state.pendingTagNames,
  ]);
  const popularSuggestions = usePopularTagSuggestions(note.id);

  const trimmedTagInput = state.tagInput.trim();
  const suggestions =
    trimmedTagInput === ''
      ? (popularSuggestions.data ?? []).filter((tag) => !noteTagNames.has(tag.name))
      : tagOptions(allTags)
          .filter(
            (tag) =>
              tag.name.toLowerCase().includes(trimmedTagInput.toLowerCase()) &&
              !noteTagNames.has(tag.name),
          )
          .slice(0, 8);

  return {
    title: state.title,
    body: state.body,
    patchTitle: (title: string) => { dispatch({ type: 'patchTitle', title }); },
    patchBody: (body: string) => { dispatch({ type: 'patchBody', body }); },
    close,
    saveError,
    conflict,
    saveCopy,
    overwrite: async () => {
      if (conflict?.current == null || conflict.current.trashed) return;
      baseline.current = conflict.current;
      await close();
    },
    toggleCheckbox: (body: string) => {
      dispatch({ type: 'patchBody', body });
      void commitNonEmptyTextChanges();
    },
    commit,
    archiveAndClose,
    deleteAndClose,
    pin,
    removeExistingTag,
    tagInputRef,
    tags: {
      input: state.tagInput,
      pendingNames: state.pendingTagNames,
      showSuggestions: state.showSuggestions,
      suggestions,
      showTagSuggestions: () => { dispatch({ type: 'showSuggestions', show: true }); },
      handleInputChange: handleTagInputChange,
      handleInputBlur: handleTagInputBlur,
      handleKeyDown: handleTagKeyDown,
      stage: stageTag,
      removePending: (tagName: string) => { dispatch({ type: 'removePendingTag', tagName }); },
    },
  };
}
