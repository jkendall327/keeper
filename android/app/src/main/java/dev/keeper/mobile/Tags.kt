package dev.keeper.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.triStateToggleable
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.semantics.Role
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

internal data class TagChange(val add: Set<String>, val remove: Set<String>) {
    fun apply(note: Note): Note {
        check(!note.trashed)
        val tags = (note.tags - remove) + (add - note.tags.toSet())
        require(tags.size <= 512)
        return note.copy(tags = tags)
    }

    fun undo(current: Note, original: Note) =
        TagChange(remove.intersect(original.tags.toSet()), add - original.tags.toSet()).apply(current)
}

@Composable
internal fun BulkTags(notes: List<Note>, options: List<String>, dismiss: () -> Unit, apply: (TagChange) -> Unit) {
    val counts = remember(notes) { notes.flatMap { it.tags }.groupingBy { it }.eachCount() }
    val common = counts.filterValues { it == notes.size }.keys
    var mixed by remember { mutableStateOf((counts.keys - common).toList()) }
    val title = if (notes.size == 1) "Edit tags" else "Edit tags on " + notes.size + " notes"
    TagPicker(options + counts.keys + "TODO", common.toList(), dismiss, mixed,
        { mixed = mixed - it }, title) { chosen ->
        apply(TagChange(chosen.toSet() - common, counts.keys - mixed.toSet() - chosen.toSet()))
    }
}

@Composable
fun TagPicker(options: List<String>, selected: List<String>,
              dismiss: () -> Unit, mixed: List<String> = emptyList(), resolve: ((String) -> Unit)? = null,
              title: String = "Edit tags", apply: (List<String>) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var chosen by rememberSaveable { mutableStateOf(ArrayList(selected)) }
    val name = query.trim()
    val names = remember(options, selected) { (selected + options).distinct().sortedBy { it.lowercase() } }
    val existing = (names + chosen).find { it.equals(name, true) }
    val add = name.isNotEmpty() && existing == null && name.length <= 512
    AlertDialog(onDismissRequest = dismiss, title = { Text(title) },
        text = {
            Column {
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text("Find or create a tag") })
                if (add) TextButton(onClick = {
                    chosen = ArrayList(chosen + name)
                    query = ""
                }) { Text("Create “$name”", maxLines = 2, overflow = TextOverflow.Ellipsis) }
                val visible = (names + chosen).distinct().filter { it.contains(name, true) }
                LazyColumn(Modifier.heightIn(max = 340.dp)) {
                    items(visible, key = { it }) { tag ->
                        val state = when (tag) {
                            in mixed -> ToggleableState.Indeterminate
                            in chosen -> ToggleableState.On
                            else -> ToggleableState.Off
                        }
                        Row(Modifier.fillMaxWidth().triStateToggleable(state, role = Role.Checkbox) {
                            resolve?.invoke(tag)
                            chosen = ArrayList(if (tag in chosen) chosen - tag else chosen + tag)
                        }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                            TriStateCheckbox(state, null, Modifier.padding(end = 12.dp))
                            Text(tag)
                        }
                    }
                    if (visible.isEmpty() && !add) item { Text("No tags found", Modifier.padding(vertical = 14.dp)) }
                }
            }
        }, confirmButton = {
            TextButton(onClick = { apply(chosen) }) { Text("Done") }
        }, dismissButton = {
            Row {
                if (chosen.isNotEmpty() && resolve == null) TextButton(onClick = { chosen = arrayListOf() }) { Text("Clear") }
                TextButton(onClick = dismiss) { Text("Cancel") }
            }
        })
}
