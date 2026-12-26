import type { QueryClient } from '@tanstack/react-query';
import type { KeeperClient } from '../db/db-client.ts';
import type { NoteId, SightNote } from '../db/types.ts';
import { keeperKeys } from './keeper-keys.ts';
import type { Toast } from './toast.ts';

// Share one undo path across cards, the editor, chat, cleanup and keyboard actions.
// Inverses use the original client so they don't generate another notification.
export function withNoteUndo(client: KeeperClient, cache: QueryClient, notify: (toast: Toast) => void): KeeperClient {
  const { notes, tags } = client;
  function announce(count: number, action: string, reverse?: () => Promise<unknown>, removed: NoteId[] = []) {
    if (count === 0) return;
    const message = `${count === 1 ? 'Note' : `${String(count)} notes`} ${action}`;
    if (reverse === undefined) {
      notify({ message });
      return;
    }
    // Archiving or trashing removes a note from In sight. Preserve the original
    // deadlines for Undo without extending a timer or displacing another note.
    const sight = cache.getQueryData<SightNote[]>(keeperKeys.sight) ?? [];
    const slots = sight.filter(note => removed.includes(note.id)).reverse();
    notify({
      message,
      undo: async () => {
        try {
          await reverse();
          for (const { id, expiresAt } of slots) {
            if (expiresAt === null || expiresAt > Date.now()) {
              await client.sight.keep(id, undefined, undefined, expiresAt);
            }
          }
        } finally {
          await Promise.all([keeperKeys.notes, keeperKeys.reminders].map(queryKey => cache.invalidateQueries({ queryKey })));
        }
      },
    });
  }

  return {
    ...client,
    tags: {
      ...tags,
      async delete(id) {
        const tag = await tags.delete(id);
        if (tag !== null) notify({
          message: `Tag “${tag.name}” deleted`,
          undo: async () => {
            try {
              await tags.undelete(tag);
            } finally {
              await Promise.all([keeperKeys.notes, keeperKeys.tags, keeperKeys.reminders]
                .map(queryKey => cache.invalidateQueries({ queryKey })));
            }
          },
        });
        return tag;
      },
    },
    notes: {
      ...notes,
      async toggleArchive(id) {
        const note = await notes.toggleArchive(id);
        announce(1, note.archived ? 'archived' : 'unarchived', () => note.reopenedTodo === true
          ? client.todos.update(id, { completed: true })
          : notes.archiveMany([id], !note.archived), note.archived ? [id] : []);
        return note;
      },
      async archiveMany(ids, archived = true) {
        const changed = await notes.archiveMany(ids, archived);
        announce(changed.length, archived ? 'archived' : 'unarchived', () => notes.archiveMany(changed, !archived), archived ? changed : []);
        return changed;
      },
      async archiveTagged() {
        const result = await notes.archiveTagged();
        announce(result.archivedNoteCount, 'archived', () => notes.archiveMany(result.archivedIds, false), result.archivedIds);
        return result;
      },
      async trash(id) {
        await notes.trash(id);
        announce(1, 'moved to Trash', () => notes.restore(id), [id]);
      },
      async trashMany(ids) {
        await notes.trashMany(ids);
        announce(ids.length, 'moved to Trash', () => notes.restoreMany(ids), ids);
      },
      async restore(id) {
        await notes.restore(id);
        announce(1, 'restored', () => notes.trash(id));
      },
      async restoreMany(ids) {
        await notes.restoreMany(ids);
        announce(ids.length, 'restored', () => notes.trashMany(ids));
      },
      async delete(id) {
        await notes.delete(id);
        announce(1, 'permanently deleted');
      },
      async deleteMany(ids) {
        await notes.deleteMany(ids);
        announce(ids.length, 'permanently deleted');
      },
    },
  };
}
