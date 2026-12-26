import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { groupNotes, shuffleOrder } from '../components/note-groups.ts';
import { toNoteId, type NoteWithTags, type SearchFilters } from '../db/types.ts';
import { filterLocalNotes, toggleTag, validateSearch } from '../search-filters.ts';
import { highlightHtml } from '../utils/search-highlights.ts';
import { formatZonedLocalDateTimeInput, parseZonedLocalDateTimeInput } from '../utils/reminders.ts';

const tag = (id: number) => ({ id, name: `tag ${String(id)}`, icon: null });

const note = fc.record({
  pinned: fc.boolean(),
  archived: fc.boolean(),
  has_links: fc.boolean(),
  title: fc.constantFrom('', 'Plans', 'PLANS for ÉTÉ'),
  body: fc.constantFrom('buy milk', 'Milk', 'été'),
  tagIds: fc.uniqueArray(fc.integer({ min: 1, max: 4 })),
});
const notes = fc.array(note, { maxLength: 12 }).map(items => items.map(({ tagIds, ...item }, index): NoteWithTags => ({
  ...item, id: toNoteId(`n${String(index)}`), trashed: false, link_metadata: [], tags: tagIds.map(tag),
  created_at: '2025-01-15 12:00:00', updated_at: '2025-01-15 12:00:00',
})));

const filters = fc.record({
  tags: fc.uniqueArray(fc.integer({ min: 1, max: 4 })),
  match: fc.constantFrom('any', undefined),
  count: fc.constantFrom('none', 'multiple', undefined),
  links: fc.constantFrom(true, undefined),
  scope: fc.constantFrom('inbox', 'archive', 'trash', undefined),
  duplicates: fc.constantFrom(true, undefined),
}).map(raw => validateSearch(raw) as SearchFilters);

describe('note order', () => {
  it('shows every note once, in its own group, shuffled or not', () => {
    fc.assert(fc.property(notes, fc.uniqueArray(fc.nat(11), { maxLength: 5 }), fc.boolean(), notes, (list, slots, collapsed, later) => {
      const sight = list.filter((_, index) => slots.includes(index)).map(item => ({ ...item, expiresAt: null }));
      const order = shuffleOrder(groupNotes(list, false, sight, collapsed));
      // Notes may come and go after a shuffle.
      for (const current of [list, later]) {
        const groups = groupNotes(current, false, sight, collapsed, order);
        const shown = [...groups.pinned, ...groups.inSight, ...groups.regular, ...groups.archived];
        expect(shown.map(item => item.id).sort()).toEqual(current.map(item => item.id).sort());
        expect(groups.archived.every(item => item.archived)).toBe(true);
        expect(groups.pinned.every(item => item.pinned && !item.archived)).toBe(true);
        expect(groups.ordered).toHaveLength(shown.length - (collapsed ? groups.inSight.length : 0));
      }
    }));
  });
});

describe('search filters', () => {
  it('survives being written to and read from the address', () => {
    fc.assert(fc.property(fc.string(), filters, (q, options) => {
      const search = validateSearch({ ...options, q });
      expect(validateSearch(JSON.parse(JSON.stringify(search)) as Record<string, unknown>)).toEqual(search);
    }));
  });

  it('ignores anything else in the address', () => {
    fc.assert(fc.property(fc.dictionary(fc.constantFrom('q', 'tags', 'match', 'count', 'links', 'scope', 'duplicates', 'other'), fc.anything()), (search) => {
      const valid = validateSearch(search);
      expect(validateSearch({ ...valid })).toEqual(valid);
    }));
  });

  it('adds and removes a tag without disturbing the other conditions', () => {
    fc.assert(fc.property(filters, fc.integer({ min: 1, max: 4 }), (options, id) => {
      fc.pre(options.count !== 'none');
      const once = toggleTag(options, tag(id));
      expect(once.tags?.includes(id) ?? false).toBe(options.tags?.includes(id) !== true);
      const twice = toggleTag(once, tag(id));
      expect({ ...twice, tags: new Set(twice.tags) }).toEqual({ ...options, tags: new Set(options.tags) });
    }));
  });

  it('keeps exactly the notes that meet every condition', () => {
    fc.assert(fc.property(notes, fc.constantFrom('', 'milk', 'ÉTÉ', 'plans'), filters, (list, text, options) => {
      const kept = new Set(filterLocalNotes(list, text, options));
      for (const item of list) {
        const ids = item.tags.map(({ id }) => id);
        const wanted = options.tags ?? [];
        const conditions = [
          `${item.title}\n${item.body}`.toLowerCase().includes(text.toLowerCase()),
          wanted.length === 0 || (options.match === 'any' ? wanted.some(id => ids.includes(id)) : wanted.every(id => ids.includes(id))),
          options.count === undefined || (options.count === 'none' ? ids.length === 0 : ids.length > 1),
          options.links === undefined || item.has_links,
          options.scope === undefined || (options.scope !== 'trash' && item.archived === (options.scope === 'archive')),
        ];
        expect(kept.has(item)).toBe(conditions.every(Boolean));
      }
    }));
  });
});

describe('search highlights', () => {
  it('never changes the text or anything but the marks', () => {
    const word = fc.oneof(fc.string(), fc.constantFrom('İstanbul', 'ſ', 'café', 'cafe\u0301', '&amp;', '<b>', '🎉', 'mark', 'ẞ'));
    fc.assert(fc.property(fc.array(word), word, fc.boolean(), (words, query, substring) => {
      const paragraph = document.createElement('p');
      paragraph.textContent = words.join(' ');
      const html = `<a href="https://example.com/?q=mark&amp;b=1" title="mark">link</a>${paragraph.outerHTML}`;
      const before = document.createElement('div');
      before.innerHTML = html;
      const after = document.createElement('div');
      after.innerHTML = highlightHtml(html, query, substring);
      expect(after.textContent).toBe(before.textContent);
      for (const mark of after.querySelectorAll('mark')) mark.replaceWith(...mark.childNodes);
      expect(after.innerHTML).toBe(before.innerHTML);
    }));
  });
});

describe('reminder times', () => {
  it('reads back the same moment in any time zone', () => {
    const zone = fc.constantFrom('UTC', 'America/New_York', 'Europe/Dublin', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Pacific/Apia', 'America/St_Johns');
    const minute = fc.integer({ min: Date.UTC(2000, 0, 1) / 60_000, max: Date.UTC(2040, 0, 1) / 60_000 });
    fc.assert(fc.property(minute, zone, (minutes, timeZone) => {
      const instant = minutes * 60_000;
      const text = formatZonedLocalDateTimeInput(instant, timeZone);
      expect(parseZonedLocalDateTimeInput(text, timeZone, instant)).toBe(instant);
      // Without the original, a repeated hour may resolve to its other occurrence.
      const guess = parseZonedLocalDateTimeInput(text, timeZone);
      expect(guess === null ? null : formatZonedLocalDateTimeInput(guess, timeZone)).toBe(text);
    }));
  });
});
