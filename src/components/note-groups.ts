import type { NoteId, NoteWithTags, SightNote } from '../db/types.ts';

export interface NoteGroups {
  pinned: NoteWithTags[];
  inSight: NoteWithTags[];
  sightCollapsed: boolean;
  regular: NoteWithTags[];
  archived: NoteWithTags[];
  ordered: NoteWithTags[];
}

function shuffledIds(notes: NoteWithTags[]) {
  const ids = notes.map(note => note.id);
  // Fisher-Yates, with a different first card so even a two-note shuffle is visible.
  for (let i = 0; i < ids.length - 1; i++) {
    const start = i === 0 ? 1 : i;
    const j = start + Math.floor(Math.random() * (ids.length - start));
    const a = ids[i];
    const b = ids[j];
    if (a !== undefined && b !== undefined) {
      ids[i] = b;
      ids[j] = a;
    }
  }
  return ids;
}

export function shuffleOrder(groups: NoteGroups) {
  return {
    pinned: shuffledIds(groups.pinned),
    inSight: groups.sightCollapsed ? [] : shuffledIds(groups.inSight),
    regular: shuffledIds(groups.regular),
    archived: shuffledIds(groups.archived),
  };
}

// Keep fresh note data and put new arrivals first without reshuffling the rest.
function applyOrder(notes: NoteWithTags[], order?: NoteId[]) {
  if (order === undefined || order.length < 2 || notes.length < 2) return notes;
  const remaining = new Map(notes.map(note => [note.id, note]));
  const ordered: NoteWithTags[] = [];
  for (const id of order) {
    const note = remaining.get(id);
    if (note === undefined) continue;
    ordered.push(note);
    remaining.delete(id);
  }
  return [...remaining.values(), ...ordered];
}

// The grid, range selection and modal navigation share a single display order.
export function groupNotes(
  notes: NoteWithTags[],
  preserveOrder = false,
  sight: SightNote[] = [],
  sightCollapsed = false,
  order?: ReturnType<typeof shuffleOrder>,
): NoteGroups {
  if (preserveOrder) {
    const regular = applyOrder(notes, order?.regular);
    return { pinned: [], inSight: [], sightCollapsed: false, regular, archived: [], ordered: regular };
  }
  const pins: NoteWithTags[] = [];
  const others: NoteWithTags[] = [];
  const archives: NoteWithTags[] = [];
  const slots = new Map<NoteId, NoteWithTags | undefined>(sight.map(note => [note.id, undefined]));
  for (const note of notes) {
    if (note.archived) archives.push(note);
    else if (note.pinned) pins.push(note);
    else if (slots.has(note.id)) slots.set(note.id, note);
    else others.push(note);
  }
  // Map retains the slot order from the new tab page until shuffled.
  const pinned = applyOrder(pins, order?.pinned);
  const inSight = applyOrder([...slots.values()].filter(note => note !== undefined), order?.inSight);
  const regular = applyOrder(others, order?.regular);
  const archived = applyOrder(archives, order?.archived);
  const ordered = [...pinned, ...(sightCollapsed ? [] : inSight), ...regular, ...archived];
  return { pinned, inSight, sightCollapsed, regular, archived, ordered };
}
