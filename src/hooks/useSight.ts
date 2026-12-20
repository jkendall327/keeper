import { createContext, useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { SIGHT_LIMIT, type NoteId } from '../db/types.ts';
import { keeperKeys } from './keeper-keys.ts';
import { useKeeperServices } from '../services.ts';

export type Change =
  | { action: 'keep'; id: NoteId; autoExpire?: boolean }
  | { action: 'dismiss'; id: NoteId }
  | { action: 'create'; body: string; images: File[]; pinned: boolean; saved: () => void };

export function useSight(newTab: boolean) {
  const { client } = useKeeperServices();
  const [replacement, setReplacement] = useState<Change | null>(null);
  const { data, dataUpdatedAt, isError, refetch } = useQuery({
    queryKey: keeperKeys.sight,
    queryFn: ({ signal }) => client.sight.list({ signal }),
    refetchOnWindowFocus: 'always',
    // Avoid holding an SSE connection for each open new tab.
    refetchInterval: newTab ? 30_000 : false,
  });
  const [lastTick, setNow] = useState(Date.now);
  const now = Math.max(lastTick, dataUpdatedAt);
  const notes = data?.filter(note => note.expiresAt === null || note.expiresAt > now) ?? [];
  const nextExpiry = Math.min(...notes.map(note => note.expiresAt ?? Infinity));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    // React Query pauses background polling. Pause the local countdown too.
    const tick = () => { setNow(Date.now()); };
    const delay = Math.max(0, nextExpiry - Date.now());
    const timer = document.visibilityState === 'hidden'
      ? undefined
      : window.setTimeout(tick, newTab ? Math.min(60_000, delay) : delay);
    const visibilityChanged = () => {
      if (document.visibilityState === 'hidden') window.clearTimeout(timer);
      else tick();
    };
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [newTab, nextExpiry, now]);
  const mutation = useMutation({
    mutationFn: async ({ change, replaceId }: { change: Change; replaceId?: NoteId }) => {
      if (change.action === 'create') {
        await client.notes.create({
          body: change.body, images: change.images, pinned: change.pinned, inSight: true,
          ...(replaceId === undefined ? {} : { replaceSightId: replaceId }),
        });
        change.saved();
      } else if (change.action === 'keep') {
        await client.sight.keep(change.id, replaceId, change.autoExpire);
      } else {
        await client.sight.dismiss(change.id);
      }
    },
    onSettled: async () => {
      setReplacement(null);
      await refetch();
    },
  });

  function apply(change: Change) {
    if (notes.length >= SIGHT_LIMIT &&
        (change.action === 'create' || (change.action === 'keep' && !notes.some(n => n.id === change.id)))) {
      setReplacement(change);
    } else {
      mutation.mutate({ change });
    }
  }

  return {
    notes, now, apply, busy: mutation.isPending, ready: data !== undefined,
    replacement,
    cancel: () => { setReplacement(null); },
    replace: (change: Change, replaceId: NoteId) => { mutation.mutate({ change, replaceId }); },
    error: isError ? 'Could not load notes in sight.' : mutation.isError ? 'Could not update notes in sight. Try again.' : null,
    retry: () => { mutation.reset(); void refetch(); },
  };
}

export type Sight = ReturnType<typeof useSight>;
export const SightContext = createContext<Sight | null>(null);
