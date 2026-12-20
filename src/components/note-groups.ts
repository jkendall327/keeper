import type { NoteId, NoteWithTags, SightNote } from '../db/types.ts';

export interface NoteGroups {
  pinned: NoteWithTags[];
  inSight: NoteWithTags[];
  sightCollapsed: boolean;
  regular: NoteWithTags[];
  archived: NoteWithTags[];
  ordered: NoteWithTags[];
}

// The grid, range selection and modal navigation share a single display order.
export function groupNotes(notes: NoteWithTags[], preserveOrder = false, sight: SightNote[] = [], sightCollapsed = false): NoteGroups {
  if (preserveOrder) return { pinned: [], inSight: [], sightCollapsed: false, regular: notes, archived: [], ordered: notes };
  const pinned: NoteWithTags[] = [];
  const regular: NoteWithTags[] = [];
  const archived: NoteWithTags[] = [];
  const slots = new Map<NoteId, NoteWithTags | undefined>(sight.map(note => [note.id, undefined]));
  for (const note of notes) {
    if (note.archived) archived.push(note);
    else if (note.pinned) pinned.push(note);
    else if (slots.has(note.id)) slots.set(note.id, note);
    else regular.push(note);
  }
  // Map retains the slot order from the new tab page.
  const inSight = [...slots.values()].filter(note => note !== undefined);
  const ordered = [...pinned, ...(sightCollapsed ? [] : inSight), ...regular, ...archived];
  return { pinned, inSight, sightCollapsed, regular, archived, ordered };
}
