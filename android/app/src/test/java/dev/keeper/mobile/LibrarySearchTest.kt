package dev.keeper.mobile

import org.junit.Assert.*
import org.junit.Test

class LibrarySearchTest {
    private val a = Note("a", "Train timetable", "Visit Café East https://example.org", listOf("work", "trip"), false, false, "1")
    private val b = a.copy(id = "b", title = "Travel", tags = listOf("trip"), archived = true)
    private val c = a.copy(id = "c", title = "Costs", tags = listOf("work"), body = "Trains travelling east")
    private val d = a.copy(id = "d", title = "No tags", tags = emptyList(), body = "https://example.org")
    private val trash = a.copy(id = "trash", trashed = true)
    private val search = LibrarySearch(listOf(a, b, c, d, trash))
    private fun found(filters: Filters, text: String = "") = search.results(filters, text).values.flatten()

    @Test fun combineWordsAcrossFieldsAndIncludeArchiveButNeverMatchTagText() {
        assertEquals(listOf(a, c, d), found(Filters()))
        assertEquals(listOf(a, b), found(Filters(), "CAFE vi"))
        assertEquals(listOf(a), found(Filters(), "train ea"))
        assertEquals(listOf(a, c), found(Filters(), "train"))
        assertEquals(listOf(a, d, b), found(Filters(), "example.or"))
        assertTrue(found(Filters(), "trip").isEmpty())
        assertTrue(found(Filters(), "!!!").isEmpty())
        val task = a.copy(tags = listOf("TODO"), body = "Seafood")
        assertEquals(listOf(task), LibrarySearch(listOf(task, c)).results(Filters.from(Filter.Tasks), "food").values.flatten())
    }

    @Test fun toggleTagsCountsAndPropertiesIndependently() {
        val both = Filters().toggle("work").toggle("trip")
        assertEquals(listOf(a), found(both))
        val either = both.copy(any = true)
        assertEquals(listOf(a, c, b), found(either))
        assertEquals(listOf(a), found(either.toggle(Property.Multiple)))
        val plain = either.toggle(Property.Multiple).toggle(Property.Links).toggle(Property.Untagged)
        assertEquals(Filters.from(Filter.Untagged).toggle(Property.Links), plain)
        assertEquals(listOf(d), found(plain))
        assertEquals(listOf(a, b), found(plain.toggle("trip")))
        assertEquals(listOf(b), found(either.toggle(Property.Links), "travel"))
    }

    @Test fun duplicateMembershipPrecedesNarrowingAndSeparatesTrash() {
        val matches = Filters.from(Filter.Duplicates).toggle("trip").toggle(Property.Links)
        val archive = matches.toggle(Property.Inbox).toggle(Property.Archived)
        assertEquals(listOf(b), found(archive, "travel"))
        val deleted = archive.toggle(Property.Trash)
        assertTrue(found(deleted).isEmpty())
        assertEquals(listOf(trash), found(deleted.toggle(Property.Duplicates)))
        val pair = LibrarySearch(listOf(trash, trash.copy(id = "copy", tags = emptyList()), a))
        assertEquals(listOf(trash), pair.results(deleted, "train").values.flatten())
        assertEquals(listOf(a, b), found(deleted.toggle(Property.Trash)))
    }

    @Test fun shuffleStaysWithinSectionsAndUsesCurrentCopies() {
        val pin = d.copy(pinned = true)
        val sight = c.copy(sightUntil = Long.MAX_VALUE)
        val inbox = LibrarySearch(listOf(a, sight, pin)).results(Filters(), "")
        assertEquals(listOf(Section.Pinned, Section.Sight, Section.Regular), inbox.keys.toList())
        val groups = LibrarySearch(listOf(a, b, c, pin)).results(Filters(), "east")
        val order = shuffledOrder(groups)
        assertEquals(listOf(c.id, a.id), order[Section.Regular])
        assertEquals(listOf(b.id), order[Section.Archived])
        val edited = c.copy(title = "Edited")
        assertEquals(listOf(d, edited, a), listOf(a, d, edited).orderedBy(order[Section.Regular]))
        assertEquals(listOf(a, c), groups.getValue(Section.Regular))
        assertEquals(listOf(a.id, c.id), shuffledOrder(mapOf(Section.Regular to listOf(c, a)))[Section.Regular])
    }

    @Test fun selectAllExcludesHiddenConflictedAndIncompatibleNotes() {
        val visible = found(Filters().toggle("trip")) + c.copy(issue = 409) + trash
        assertEquals(listOf(a.id, b.id), visible.selectableIds(false))
        assertEquals(listOf(trash.id), visible.selectableIds(true))
    }

    @Test fun manySelectedTagsRequireOnlyOnePassOverEachNotesTags() {
        var visits = 0
        val tags = object : AbstractList<String>() {
            override val size = 256
            override fun get(index: Int): String {
                visits++
                return "tag-$index"
            }
        }
        val selected = (0 until 256).mapTo(hashSetOf()) { "tag-$it" }
        val notes = List(100) { a.copy(id = it.toString(), tags = tags) }
        assertEquals(100, LibrarySearch(notes).results(Filters(tags = selected), "").values.flatten().size)
        assertEquals(notes.size * tags.size, visits)
    }
}
