package dev.keeper.mobile

import java.io.Serializable
import java.text.Normalizer
import kotlin.random.Random

enum class Filter(val title: String) {
    Inbox("Inbox"), Tasks("TODO"), Archive("Archive"), Sight("In sight"), Trash("Trash"), All("All"),
    Pins("Pinned"), Pending("Unsynced"), Untagged("Untagged"), Links("Links"), Duplicates("Duplicates");

    companion object {
        val views = listOf(Inbox, Tasks, Archive, Sight, Trash, All)
    }
}

internal enum class Property(val label: String, val shortcut: Filter? = null) {
    Untagged("Untagged", Filter.Untagged), Multiple("2+ tags"), Links("Has links", Filter.Links),
    Inbox("Inbox"), Archived("Archived", Filter.Archive), Trash("Trash", Filter.Trash),
    Duplicates("Duplicates", Filter.Duplicates)
}

private val locations = setOf(Property.Inbox, Property.Archived, Property.Trash)
private val counts = setOf(Property.Untagged, Property.Multiple)
private val webLink = Regex("""https?://\S+""")

// Drawer shortcuts seed the same removable conditions as the filter sheet.
// Inbox is implicit only when there's no search. All keeps the archive visible even then.
internal data class Filters(
    val view: Filter = Filter.Inbox,
    val tags: Set<String> = emptySet(),
    val any: Boolean = false,
    val properties: Set<Property> = emptySet()
) : Serializable {
    val active get() = tags.isNotEmpty() || properties.isNotEmpty()
    val duplicates get() = Property.Duplicates in properties
    val drawerView get() = if (!active) view else if (tags.isEmpty()) properties.singleOrNull()?.shortcut else null

    companion object {
        fun from(view: Filter): Filters {
            val property = Property.entries.find { it.shortcut == view }
            return if (property == null) Filters(view) else Filters(properties = setOf(property))
        }
    }

    fun toggle(tag: String) = copy(tags = if (tag in tags) tags - tag else tags + tag,
        properties = properties - Property.Untagged)

    fun toggle(property: Property): Filters {
        if (property in properties) return copy(properties = properties - property)
        val others = when (property) {
            in locations -> properties - locations
            in counts -> properties - counts
            else -> properties
        }
        return if (property == Property.Untagged) copy(tags = emptySet(), any = false, properties = others + property)
            else copy(properties = others + property)
    }

    fun includes(note: Note, hasText: Boolean): Boolean {
        when {
            Property.Trash in properties -> if (!note.trashed) return false
            view == Filter.Pending && properties.none { it in locations } && !duplicates -> Unit
            note.trashed -> return false
            Property.Archived in properties -> if (!note.archived) return false
            Property.Inbox in properties || (view == Filter.Inbox && !active && !hasText) ->
                if (note.archived) return false
        }
        when (view) {
            Filter.Tasks -> if (!note.todo || note.trashed || note.archived) return false
            Filter.Pins -> if (!note.pinned || note.archived || note.trashed) return false
            Filter.Pending -> if (!note.pending) return false
            Filter.Sight -> if (!note.inSight) return false
            else -> Unit
        }
        if (Property.Untagged in properties && note.tags.isNotEmpty()) return false
        if (Property.Multiple in properties && note.tags.size < 2) return false
        if (tags.isNotEmpty()) {
            if (any && note.tags.none { it in tags }) return false
            if (!any && (note.tags.size < tags.size || note.tags.count { it in tags } != tags.size)) return false
        }
        return Property.Links !in properties || webLink.containsMatchIn(note.body)
    }
}

private val marks = Regex("""\p{Mn}+""")
private val separators = Regex("""[^\p{L}\p{N}\p{Co}]+""")
private val whitespace = Regex("""\s+""")

private fun words(text: String): String {
    val folded = Normalizer.normalize(text.lowercase(), Normalizer.Form.NFD).replace(marks, "")
    return folded.replace(separators, " ").trim()
}

// Index the local snapshot, including queued edits. Prepare text only on the
// first full-text search. A space bounds each word, a newline separates fields.
internal class LibrarySearch(private val notes: List<Note>) {
    private val text by lazy { notes.associate { it.id to " ${words(it.title)} \n ${words(it.body)} " } }

    // Determine membership before narrowing. Pending attachments acquire
    // distinct media IDs at upload and cannot be compared by body yet.
    private val copies by lazy { duplicates(false) }
    private val deletedCopies by lazy { duplicates(true) }

    private fun duplicates(trash: Boolean): List<Note> =
        notes.asSequence().filter { it.trashed == trash && it.files.isEmpty() }
            .groupBy { it.body }.values.filter { it.size > 1 }
            .map { group -> group.maxOf { it.updated } to group }
            .sortedWith(compareByDescending<Pair<String, List<Note>>> { it.first }.thenBy { it.second.first().body })
            .flatMap { (_, group) -> group.sortedWith(compareBy<Note> { it.archived }
                .thenByDescending { it.pinned }.thenByDescending { it.updated }) }

    fun results(filters: Filters, query: String): Map<Section, List<Note>> {
        val search = query.trim()
        val tasks = filters.view == Filter.Tasks
        val tokens = if (search.isEmpty() || tasks) emptyList() else
            search.split(whitespace).map(::words).filter(String::isNotEmpty)
        val terms = tokens.mapIndexed { i, word -> " $word" + if (i == tokens.lastIndex) "" else " " }
        fun matches(note: Note): Boolean {
            if (!filters.includes(note, search.isNotEmpty())) return false
            if (search.isEmpty()) return true
            if (tasks) return note.title.contains(search, true) || note.body.contains(search, true)
            return terms.isNotEmpty() && terms.all { text.getValue(note.id).contains(it) }
        }

        if (filters.duplicates) {
            val candidates = if (Property.Trash in filters.properties) deletedCopies else copies
            return mapOf(Section.Regular to candidates.filter(::matches))
        }
        val inbox = filters.view == Filter.Inbox && !filters.active && search.isEmpty()
        return notes.asSequence().filter(::matches).groupBy {
            when {
                it.archived -> Section.Archived
                it.pinned -> Section.Pinned
                inbox && it.inSight -> Section.Sight
                else -> Section.Regular
            }
        }.toSortedMap()
    }
}

internal enum class Section { Pinned, Sight, Regular, Archived }

internal typealias Shuffle = Map<Section, List<String>>

internal fun shuffledOrder(groups: Map<Section, List<Note>>): Shuffle = groups.mapValues { (_, notes) ->
    val ids = notes.mapTo(mutableListOf()) { it.id }
    // Always change the first card, including when there are just two.
    for (i in 0 until ids.lastIndex) {
        val j = Random.nextInt(maxOf(1, i), ids.size)
        java.util.Collections.swap(ids, i, j)
    }
    ids
}

internal fun List<Note>.orderedBy(ids: List<String>?): List<Note> {
    if (ids == null || ids.size < 2 || size < 2) return this
    val remaining = associateByTo(linkedMapOf()) { it.id }
    val shuffled = ids.mapNotNull { remaining.remove(it) }
    return remaining.values + shuffled
}

// Unsynced can contain both kinds of note. A batch must share the same actions.
internal fun List<Note>.selectableIds(trashed: Boolean) = asSequence()
    .filter { it.issue == null && it.trashed == trashed }.mapTo(arrayListOf()) { it.id }
