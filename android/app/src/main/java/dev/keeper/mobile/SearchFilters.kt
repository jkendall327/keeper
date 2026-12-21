package dev.keeper.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun SearchFilters(options: List<String>, filters: Filters, results: Int?,
                           change: (Filters) -> Unit, close: () -> Unit) {
    var find by rememberSaveable { mutableStateOf("") }
    val names = remember(options, filters.tags, find) {
        (options + filters.tags).distinct().filter { it.contains(find.trim(), true) }.sortedBy { it.lowercase() }
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Filters", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
            if (filters.active) TextButton(onClick = { change(Filters(filters.view)) }) { Text("Clear filters") }
            TextButton(onClick = close) { Text("Done") }
        }
        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false), contentPadding = PaddingValues(horizontal = 20.dp)) {
            item {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Property.entries.forEach { property ->
                        FilterChip(selected = property in filters.properties,
                            onClick = { change(filters.toggle(property)) }, label = { Text(property.label) })
                    }
                }
                HorizontalDivider(Modifier.padding(vertical = 10.dp))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Tags", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    FilterChip(!filters.any, { change(filters.copy(any = false)) }, { Text("Match all") })
                    FilterChip(filters.any, { change(filters.copy(any = true)) }, { Text("Match any") },
                        enabled = Property.Untagged !in filters.properties)
                }
                OutlinedTextField(find, { find = it }, Modifier.fillMaxWidth().padding(vertical = 6.dp),
                    singleLine = true, placeholder = { Text("Find a tag") })
            }
            items(names, key = { it }) { tag ->
                val checked = tag in filters.tags
                Row(Modifier.fillMaxWidth().toggleable(checked, role = Role.Checkbox) { change(filters.toggle(tag)) }
                    .heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked, null, Modifier.padding(end = 12.dp))
                    Text(tag)
                }
            }
            if (names.isEmpty()) item { Text("No tags found", Modifier.padding(vertical = 14.dp)) }
        }
        HorizontalDivider()
        Text(resultCount(results), Modifier.padding(horizontal = 20.dp, vertical = 12.dp), style = MaterialTheme.typography.labelLarge)
    }
}
