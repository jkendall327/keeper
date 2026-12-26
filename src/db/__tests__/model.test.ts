import { expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createKeeperDB } from '../db-impl.ts';
import { RevisionConflict, type KeeperDB, type NoteId, type NoteWithTags, type SearchOptions } from '../types.ts';
import { extractUrls } from '../url-detect.ts';
import type { SqliteDb } from '../sqlite-db.ts';
import { createTestDb } from './test-db.ts';

// Runs random sequences of operations against real SQLite and a plain model of
// what the library should contain. Compares every view after every step.

interface ModelNote {
  id: NoteId;
  row: number;
  title: string;
  body: string;
  tags: Set<string>;
  pinned: boolean;
  archived: boolean;
  completed: { wasArchived: boolean } | null;
  trashed: boolean;
  revision: number;
  updated: number;
}

const TAGS = ['TODO', 'home', 'work'];
const WORDS = ['apple', 'apricot', 'banana', 'https://a.example/x', 'http://b.example/y'];

const slot = fc.nat(20);
const slots = fc.array(slot, { minLength: 1, maxLength: 4 });
const tag = fc.constantFrom(...TAGS);
// A small vocabulary makes duplicate bodies, shared links and search hits common.
const text = fc.array(fc.constantFrom(...WORDS), { maxLength: 3 }).map(words => words.join(' '));

const operation = fc.oneof(
  { weight: 5, arbitrary: fc.record({ op: fc.constant('create' as const), title: text, body: text, pinned: fc.boolean(), tags: fc.array(tag, { maxLength: 3 }) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('update' as const), slot, title: fc.option(text), body: fc.option(text), revision: fc.constantFrom('current', 'stale', 'omitted') }) },
  { weight: 5, arbitrary: fc.record({ op: fc.constantFrom('pin' as const, 'toggleArchive' as const, 'complete' as const, 'reopen' as const), slot }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constantFrom('archive' as const, 'unarchive' as const, 'trash' as const, 'restore' as const, 'delete' as const), slots, single: fc.boolean() }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constantFrom('addTag' as const, 'removeTag' as const), slots, tag, single: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('renameTag' as const), from: tag, to: tag }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('deleteTag' as const), tag, undo: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('icon' as const), tag, icon: fc.constantFrom('star', 'home', null) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constantFrom('archiveTagged' as const, 'deduplicate' as const) }) },
);
type Operation = typeof operation extends fc.Arbitrary<infer T> ? T : never;

const filters = fc.record({
  text: fc.constantFrom('', 'ap', 'APPLE', 'banana ap', 'missing'),
  tags: fc.uniqueArray(tag, { maxLength: 3 }),
  any: fc.boolean(),
  count: fc.constantFrom(undefined, 'none' as const, 'multiple' as const),
  links: fc.boolean(),
  scope: fc.constantFrom(undefined, 'inbox' as const, 'archive' as const, 'trash' as const),
  duplicates: fc.boolean(),
});
type Filters = typeof filters extends fc.Arbitrary<infer T> ? T : never;

/** Compares items by the first part of their keys that differs. */
function by<T>(key: (item: T) => (string | number)[]) {
  return (a: T, b: T) => {
    const other = key(b);
    for (const [i, value] of key(a).entries()) {
      const against = other[i] ?? 0;
      if (value !== against) return value < against ? -1 : 1;
    }
    return 0;
  };
}

class Library {
  notes: ModelNote[] = [];
  tags = new Set<string>();
  icons = new Map<string, string | null>();
  rows = 0;
  clock = 0;
  readonly sql: SqliteDb;
  readonly db: KeeperDB;

  constructor() {
    this.sql = createTestDb();
    this.db = createKeeperDB({
      db: this.sql,
      generateId: () => `note-${String(++this.rows)}`,
      now: () => new Date(this.clock).toISOString().replace('T', ' ').slice(0, 23),
    });
  }

  pick(index: number) {
    return this.notes.length === 0 ? undefined : this.notes[index % this.notes.length];
  }

  setArchived(note: ModelNote, archived: boolean) {
    note.archived = archived;
    if (!archived) note.completed = null;
  }

  setTrashed(note: ModelNote, trashed: boolean) {
    if (note.trashed !== trashed) note.revision++;
    note.trashed = trashed;
  }

  untag(note: ModelNote, name: string) {
    if (note.tags.delete(name) && name === 'TODO') note.completed = null;
  }

  async apply(step: Operation, elapsed: number) {
    const { db } = this;
    // Several changes can share a timestamp.
    this.clock += elapsed;
    switch (step.op) {
      case 'create': {
        const note = await db.createNote({ title: step.title, body: step.body, pinned: step.pinned, initialTagNames: step.tags });
        for (const name of step.tags) this.tags.add(name);
        this.notes.push({
          id: note.id, row: this.rows, title: step.title, body: step.body, tags: new Set(step.tags), pinned: step.pinned,
          archived: false, completed: null, trashed: false, revision: 1, updated: this.clock,
        });
        this.expectSame(note, this.notes.at(-1));
        return;
      }
      case 'update': {
        const note = this.pick(step.slot);
        if (note === undefined) return;
        const input = {
          id: note.id,
          ...(step.title === null ? {} : { title: step.title }),
          ...(step.body === null ? {} : { body: step.body }),
          ...(step.revision === 'omitted' ? {} : { revision: note.revision - Number(step.revision === 'stale') }),
        };
        if (step.revision === 'stale') {
          await expect(db.updateNote(input)).rejects.toThrow(RevisionConflict);
          return;
        }
        const updated = await db.updateNote(input);
        const title = step.title ?? note.title;
        const body = step.body ?? note.body;
        if (title !== note.title || body !== note.body) note.revision++;
        Object.assign(note, { title, body, updated: this.clock });
        this.expectSame(updated, note);
        return;
      }
      case 'pin': {
        const note = this.pick(step.slot);
        if (note === undefined) return;
        note.pinned = !note.pinned;
        this.expectSame(await db.togglePinNote(note.id), note);
        return;
      }
      case 'toggleArchive': {
        const note = this.pick(step.slot);
        if (note === undefined) return;
        const wasCompleted = note.completed !== null;
        this.setArchived(note, !note.archived);
        const result = await db.toggleArchiveNote(note.id);
        this.expectSame(result, note);
        expect(result.reopenedTodo).toBe(wasCompleted);
        return;
      }
      case 'complete':
      case 'reopen': {
        const note = this.pick(step.slot);
        if (note === undefined) return;
        const completing = step.op === 'complete';
        const allowed = !note.trashed && note.tags.has('TODO') && (note.completed === null) === completing;
        expect(await db.updateTodo(note.id, { completed: completing })).toBe(allowed);
        if (!allowed) return;
        const wasArchived = note.completed?.wasArchived ?? note.archived;
        note.archived = completing || wasArchived;
        note.completed = completing ? { wasArchived } : null;
        return;
      }
      case 'archive':
      case 'unarchive':
      case 'trash':
      case 'restore':
      case 'delete': {
        const picked = step.slots.map(index => this.pick(index)).filter(note => note !== undefined);
        const chosen = step.single ? picked.slice(0, 1) : picked;
        const ids = chosen.map(note => note.id);
        const [first] = ids;
        if (first === undefined) return;
        if (step.op === 'delete') {
          await (step.single ? db.deleteNote(first) : db.deleteNotes(ids));
          this.notes = this.notes.filter(note => !chosen.includes(note));
        } else if (step.op === 'trash' || step.op === 'restore') {
          const trashed = step.op === 'trash';
          if (step.single) await (trashed ? db.trashNote(first) : db.restoreNote(first));
          else await (trashed ? db.trashNotes(ids) : db.restoreNotes(ids));
          for (const note of chosen) this.setTrashed(note, trashed);
        } else {
          const archived = step.op === 'archive';
          const affected = new Set(chosen.filter(note => note.archived !== archived && note.completed === null));
          expect((await db.archiveNotes(ids, archived)).sort()).toEqual([...affected].map(note => note.id).sort());
          for (const note of affected) this.setArchived(note, archived);
        }
        return;
      }
      case 'addTag':
      case 'removeTag': {
        const picked = step.slots.map(index => this.pick(index)).filter(note => note !== undefined);
        const chosen = step.single ? picked.slice(0, 1) : picked;
        const [first] = chosen;
        if (first === undefined) return;
        const adding = step.op === 'addTag';
        // TODO is recognized in any case. Spaces around a name don't make a new tag.
        const typed = step.tag === 'TODO' ? 'todo' : ` ${step.tag} `;
        for (const note of chosen) {
          if (adding) note.tags.add(step.tag);
          else this.untag(note, step.tag);
        }
        if (adding) this.tags.add(step.tag);
        if (step.single) {
          this.expectSame(await (adding ? db.addTag(first.id, typed) : db.removeTag(first.id, step.tag)), first);
        } else {
          const ids = chosen.map(note => note.id);
          await (adding ? db.addTagToNotes(ids, typed) : db.removeTagFromNotes(ids, step.tag));
        }
        return;
      }
      case 'renameTag': {
        await db.renameTag(step.from, step.to);
        if (step.from === step.to || !this.tags.delete(step.from)) return;
        const icon = this.icons.get(step.from) ?? null;
        this.icons.delete(step.from);
        if (!this.tags.has(step.to)) this.icons.set(step.to, icon);
        this.tags.add(step.to);
        for (const note of this.notes) {
          if (!note.tags.has(step.from)) continue;
          this.untag(note, step.from);
          note.tags.add(step.to);
        }
        return;
      }
      case 'deleteTag': {
        const row = (await db.getAllTags()).find(candidate => candidate.name === step.tag);
        expect(row !== undefined).toBe(this.tags.delete(step.tag));
        if (row === undefined) return;
        const deleted = await db.deleteTag(row.id);
        if (step.undo) {
          // Undo puts back everything, including which TODOs were completed.
          this.tags.add(step.tag);
          if (deleted !== null) await db.restoreTag(deleted);
          expect(await db.getAllTags()).toContainEqual(row);
          return;
        }
        this.icons.delete(step.tag);
        for (const note of this.notes) this.untag(note, step.tag);
        return;
      }
      case 'icon': {
        const row = (await db.getAllTags()).find(candidate => candidate.name === step.tag);
        if (row === undefined) return;
        await db.updateTagIcon(row.id, step.icon);
        this.icons.set(step.tag, step.icon);
        return;
      }
      case 'archiveTagged': {
        const affected = this.notes.filter(note =>
          !note.archived && !note.trashed && note.tags.size > 0 && !note.tags.has('TODO'));
        expect((await db.archiveTaggedNotes()).archivedIds.sort()).toEqual(affected.map(note => note.id).sort());
        for (const note of affected) this.setArchived(note, true);
        return;
      }
      case 'deduplicate': {
        let removed = 0;
        const survivors = new Map<string, ModelNote>();
        for (const note of this.notes) {
          if (note.trashed) continue;
          const survivor = survivors.get(note.body);
          if (survivor === undefined) {
            survivors.set(note.body, note);
          } else {
            for (const name of note.tags) survivor.tags.add(name);
            this.setTrashed(note, true);
            removed++;
          }
        }
        expect(await db.deduplicateNotes()).toEqual({ removedNoteCount: removed });
      }
    }
  }

  expectSame(actual: NoteWithTags, note: ModelNote | undefined) {
    if (note === undefined) throw new Error('Missing model note');
    for (const item of actual.tags) expect(item.icon).toBe(this.icons.get(item.name) ?? null);
    expect({ ...actual, tags: actual.tags.map(item => item.name).sort() }).toMatchObject({
      id: note.id, title: note.title, body: note.body, tags: [...note.tags].sort(),
      has_links: note.body.includes('http'), pinned: note.pinned, archived: note.archived,
      trashed: note.trashed, todoCompleted: note.completed !== null, revision: note.revision,
    });
  }

  expectList(actual: NoteWithTags[], expected: ModelNote[]) {
    expect(actual.map(note => note.id)).toEqual(expected.map(note => note.id));
    actual.forEach((note, i) => { this.expectSame(note, expected[i]); });
  }

  // Inbox first, then pinned, then most recently edited.
  sorted(keep: (note: ModelNote) => boolean) {
    return this.notes.filter(keep).sort(by(note => [Number(note.archived), -Number(note.pinned), -note.updated, -note.row]));
  }

  duplicates(trashed: boolean) {
    const group = (body: string) => this.notes.filter(note => note.trashed === trashed && note.body === body);
    return this.sorted(note => note.trashed === trashed && group(note.body).length > 1)
      .sort(by(note => [-Math.max(...group(note.body).map(other => other.updated)), note.body]));
  }

  async checkViews() {
    const { db, sql } = this;
    const live = this.sorted(note => !note.trashed);
    this.expectList(await db.getAllNotes(), live.filter(note => !note.archived));
    this.expectList(await db.getArchivedNotes(), live.filter(note => note.archived));
    this.expectList(await db.getUntaggedNotes(), live.filter(note => note.tags.size === 0));
    this.expectList(await db.getLinkedNotes(), live.filter(note => note.body.includes('http')));
    this.expectList(await db.getOpenTodos(), live.filter(note => note.tags.has('TODO') && note.completed === null));
    this.expectList(await db.getDuplicateNotes(), this.duplicates(false));
    this.expectList(await db.getTrashedNotes(),
      this.notes.filter(note => note.trashed).sort(by(note => [-note.updated, -note.row])));

    const tags = await db.getAllTags();
    expect(tags.map(item => item.name)).toEqual([...this.tags].sort());
    for (const item of tags) this.expectList(await db.getNotesForTag(item.id), live.filter(note => note.tags.has(item.name)));

    const [target] = this.notes;
    if (target !== undefined) {
      const uses = [...this.tags].filter(name => !target.tags.has(name))
        .map(name => ({ name, count: this.notes.filter(note => !note.trashed && note.tags.has(name)).length }))
        .filter(({ count }) => count > 0)
        .sort(by(({ name, count }) => [-count, name]));
      expect((await db.getPopularTagSuggestions(target.id, 2)).map(item => item.name))
        .toEqual(uses.slice(0, 2).map(({ name }) => name));
    }

    const ids = [...this.notes.map(note => note.id), 'gone' as NoteId, ...this.notes.slice(0, 1).map(note => note.id)];
    const resolved = await db.resolveNotes(ids);
    expect(resolved.map(result => [result.id, result.status]))
      .toEqual(ids.map(id => [id, id === 'gone' ? 'missing' : 'found']));
    for (const result of resolved) {
      expect(await db.getNote(result.id)).toEqual(result.note);
    }

    const phone = await db.getMobileNotes(true);
    expect(phone).toHaveLength(this.notes.length);
    expect((await db.getMobileNotes()).every(note => !note.trashed)).toBe(true);
    for (const note of phone) {
      const found = this.notes.find(candidate => candidate.id === note.id);
      expect({ ...note, tags: note.tags.sort() }).toMatchObject({
        revision: found?.revision, title: found?.title, body: found?.body, trashed: found?.trashed,
        pinned: found?.pinned, archived: found?.archived, tags: [...(found?.tags ?? [])].sort(),
      });
    }

    // Compares the index with the notes themselves, unlike a search for known words.
    sql.run("INSERT INTO notes_fts(notes_fts, rank) VALUES ('integrity-check', 1)");
    expect(sql.query('PRAGMA foreign_key_check')).toEqual([]);
    expect(sql.query('SELECT note_id, url FROM note_links ORDER BY note_id, position').map(row => [row['note_id'], row['url']]))
      .toEqual([...this.notes].sort((a, b) => a.id < b.id ? -1 : 1)
        .flatMap(note => [...new Set(extractUrls(note.body))].map(url => [note.id, url])));
  }

  async checkSearch(search: Filters) {
    const tagIds = new Map((await this.db.getAllTags()).map(item => [item.name, item.id]));
    const names = search.tags.filter(name => tagIds.has(name));
    const options: SearchOptions = {
      ...(names.length === 0 ? {} : { tags: names.map(name => tagIds.get(name) ?? 0) }),
      ...(search.any ? { match: 'any' } : {}),
      ...(search.count === undefined ? {} : { count: search.count }),
      ...(search.links ? { links: true } : {}),
      ...(search.scope === undefined ? {} : { scope: search.scope }),
      ...(search.duplicates ? { duplicates: true } : {}),
    };
    const actual = await this.db.search(search.text, options);
    if (search.text === '' && Object.keys(options).every(key => key === 'match')) {
      expect(actual).toEqual([]);
      return;
    }
    const words = search.text.toLowerCase().split(' ').filter(word => word !== '');
    const trashed = search.scope === 'trash';
    const pool = search.duplicates ? this.duplicates(trashed) : this.sorted(note => note.trashed === trashed);
    const expected = pool.filter((note) => {
      const tokens = `${note.title} ${note.body}`.toLowerCase().split(/[^a-z0-9]+/);
      const shared = names.filter(name => note.tags.has(name)).length;
      return words.every((word, i) => tokens.some(token => i === words.length - 1 ? token.startsWith(word) : token === word)) &&
        (names.length === 0 || (search.any ? shared > 0 : shared === names.length)) &&
        (search.count !== 'none' || note.tags.size === 0) && (search.count !== 'multiple' || note.tags.size > 1) &&
        (!search.links || note.body.includes('http')) &&
        (search.scope !== 'inbox' || !note.archived) && (search.scope !== 'archive' || note.archived);
    });
    if (words.length === 0 || search.duplicates) {
      this.expectList(actual, expected);
      return;
    }
    // Text matches are ordered by relevance, still with archived notes last.
    expect(actual.map(note => note.id).sort()).toEqual(expected.map(note => note.id).sort());
    const order = actual.map(note => [Number(note.archived), note.rank]);
    expect(order).toEqual([...order].sort(by(key => key)));
  }
}

it('keeps every view, search, tag, revision and index consistent through any sequence of operations', async () => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.tuple(operation, filters, fc.nat(1)), { minLength: 1, maxLength: 30, size: 'max' }),
    async (steps) => {
      const library = new Library();
      try {
        for (const [step, search, elapsed] of steps) {
          await library.apply(step, elapsed);
          await library.checkViews();
          await library.checkSearch(search);
        }
      } finally {
        library.sql.close?.();
      }
    },
  ), { numRuns: 60 });
}, 60_000);

it('accepts any search text and any note text', async () => {
  const library = new Library();
  const anything = fc.string({ unit: 'binary', maxLength: 60 });
  try {
    await fc.assert(fc.asyncProperty(anything, anything, anything, async (title, body, query) => {
      const created = await library.db.createNote({ title, body });
      expect(created).toMatchObject({ title, body });
      expect(await library.db.getNote(created.id)).toEqual(created);
      await library.db.search(query);
      await library.db.search(body);
    }), { numRuns: 300 });
    library.sql.run("INSERT INTO notes_fts(notes_fts, rank) VALUES ('integrity-check', 1)");
  } finally {
    library.sql.close?.();
  }
});
