import { useEffect, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { TODO_TAG, type CreateNoteInput } from '../db/types.ts';

interface UseWebShareTargetOptions {
  createNote: (input: CreateNoteInput) => Promise<unknown>;
}

export function useWebShareTarget({ createNote }: UseWebShareTargetOptions) {
  const navigate = useNavigate();
  const processedShareUrl = useRef<string | null>(null);

  useEffect(() => {
    if (window.location.pathname !== '/share') return;
    const shareUrl = window.location.href;
    if (processedShareUrl.current === shareUrl) return;
    processedShareUrl.current = shareUrl;

    // Search nicknames can put the text in the fragment to keep it out of server logs.
    const params = new URLSearchParams(window.location.hash === '' ? window.location.search : window.location.hash.slice(1));
    const todo = params.get('todo') === '1';
    const title = params.get('title') ?? '';
    const text = params.get('text') ?? '';
    const url = params.get('url') ?? '';

    const parts: string[] = [];
    if (title !== '') parts.push(title);
    if (text !== '') parts.push(text);
    if (url !== '' && url !== text) parts.push(url);
    const body = parts.join('\n');

    void (async () => {
      if (body !== '') {
        await createNote({ body, pinned: params.get('pin') === '1', ...(todo ? { initialTagNames: [TODO_TAG] } : {}) });
      }

      await navigate({ to: todo ? '/todos' : '/inbox', replace: true, search: {} });
    })();
  }, [createNote, navigate]);
}
