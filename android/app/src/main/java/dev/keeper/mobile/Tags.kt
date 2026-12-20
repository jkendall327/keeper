package dev.keeper.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

enum class Filter(val title: String) {
    Inbox("Inbox"), Tasks("TODO"), Archive("Archive"), Sight("In sight"), Trash("Trash"), All("All"),
    Pins("Pinned"), Pending("Unsynced");

    companion object {
        val strip = listOf(Inbox, Tasks, Archive, Sight, Trash, All)
    }
}

fun Note.matches(filter: Filter, query: String, selected: List<String>): Boolean {
    val included = when (filter) {
        Filter.Trash -> trashed
        Filter.Pending -> pending
        Filter.Inbox -> !trashed && !archived
        Filter.Tasks -> !trashed && !archived && todo
        Filter.Pins -> !trashed && !archived && pinned
        Filter.Archive -> !trashed && archived
        Filter.Sight -> inSight
        Filter.All -> !trashed
    }
    return included && tags.containsAll(selected) && (query.isEmpty() ||
        body.contains(query, true) || title.contains(query, true) || tags.any { it.contains(query, true) })
}

@Composable
fun TagPicker(options: List<String>, selected: List<String>, editing: Boolean,
              dismiss: () -> Unit, apply: (List<String>) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var chosen by rememberSaveable { mutableStateOf(ArrayList(selected)) }
    val name = query.trim()
    val names = remember(options, selected) { (selected + options).distinct().sortedBy { it.lowercase() } }
    val existing = (names + chosen).find { it.equals(name, true) }
    val add = editing && name.isNotEmpty() && existing == null && name.length <= 512
    AlertDialog(onDismissRequest = dismiss, title = { Text(if (editing) "Edit tags" else "Filter by tags") },
        text = {
            Column {
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text(if (editing) "Find or create a tag" else "Find a tag") })
                if (add) TextButton(onClick = {
                    chosen = ArrayList(chosen + name)
                    query = ""
                }) { Text("Create “$name”", maxLines = 2, overflow = TextOverflow.Ellipsis) }
                if (!editing && chosen.size > 1) Text("Matches all selected tags", Modifier.padding(top = 8.dp))
                val visible = (names + chosen).distinct().filter { it.contains(name, true) }
                LazyColumn(Modifier.heightIn(max = 340.dp)) {
                    items(visible, key = { it }) { tag ->
                        val checked = tag in chosen
                        Row(Modifier.fillMaxWidth().clickable {
                            chosen = ArrayList(if (checked) chosen - tag else chosen + tag)
                        }.heightIn(min = 46.dp), verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked, null, Modifier.padding(end = 12.dp))
                            Text(tag)
                        }
                    }
                    if (visible.isEmpty() && !add) item { Text("No tags found", Modifier.padding(vertical = 14.dp)) }
                }
            }
        }, confirmButton = {
            TextButton(onClick = { apply(chosen) }) { Text(if (editing) "Done" else "Apply") }
        }, dismissButton = {
            Row {
                if (chosen.isNotEmpty()) TextButton(onClick = { chosen = arrayListOf() }) { Text("Clear") }
                TextButton(onClick = dismiss) { Text("Cancel") }
            }
        })
}
