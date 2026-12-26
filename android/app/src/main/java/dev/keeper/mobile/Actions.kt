package dev.keeper.mobile

enum class NoteAction(val message: String) {
    Archive("Archived"), Unarchive("Unarchived"), Trash("Moved to trash"), Restore("Restored"),
    Pin("Pinned"), Unpin("Unpinned");

    fun apply(note: Note): Note {
        check(!note.trashed || this == Restore)
        return when (this) {
            Archive, Unarchive -> note.copy(archived = this == Archive)
            Trash, Restore -> note.copy(trashed = this == Trash)
            Pin, Unpin -> note.copy(pinned = this == Pin)
        }
    }

    fun undo(current: Note, original: Note): Note = when (this) {
        Archive, Unarchive -> current.copy(archived = original.archived)
        Trash, Restore -> current.copy(trashed = original.trashed)
        Pin, Unpin -> current.copy(pinned = original.pinned)
    }
}

private val taskBox = Regex("""\[[ xX]]""")
internal fun String.uncheckedTasks() = replace(taskBox, "[ ]")

fun Note.toggleTask(index: Int): Note {
    check(!trashed && body[index] in " xX")
    return copy(body = body.replaceRange(index, index + 1, if (body[index] == ' ') "x" else " "))
}
