package dev.keeper.mobile

import android.text.format.DateUtils
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.foundation.clickable
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Tool(icon: ImageVector, label: String, enabled: Boolean = true, active: Boolean = false,
         onClick: () -> Unit) {
    TooltipBox(positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
        tooltip = { PlainTooltip { Text(label) } }, state = rememberTooltipState()) {
        IconButton(onClick = onClick, enabled = enabled, colors = if (active)
            IconButtonDefaults.filledTonalIconButtonColors() else IconButtonDefaults.iconButtonColors()) {
            Icon(icon, label)
        }
    }
}

@Composable
fun pinIcon(pinned: Boolean) = ImageVector.vectorResource(
    if (pinned) R.drawable.ic_pinned else R.drawable.ic_push_pin)

@Composable
fun LibraryBar(query: String, onQuery: (String) -> Unit, filter: Filter, tags: List<String>,
               attention: Boolean, open: () -> Unit, clear: () -> Unit) {
    val active = filter != Filter.Inbox || tags.isNotEmpty()
    val name = if (tags.isEmpty()) filter.title else
        (if (filter == Filter.All) "" else filter.title + " · ") + tags.joinToString(" + ") { "#$it" }
    val color = MaterialTheme.colorScheme.surfaceContainerHigh
    TextField(query, onQuery, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        singleLine = true, shape = RoundedCornerShape(32.dp),
        colors = TextFieldDefaults.colors(focusedContainerColor = color, unfocusedContainerColor = color,
            focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
            unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent),
        leadingIcon = {
            IconButton(onClick = open) {
                BadgedBox(badge = { if (attention) Badge() }) { Icon(Icons.Default.Menu, "Open navigation") }
            }
        },
        placeholder = { Text("Search $name", maxLines = 1, overflow = TextOverflow.Ellipsis) },
        label = if (!active || query.isEmpty()) null else ({ Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) }),
        trailingIcon = {
            if (query.isNotEmpty()) Tool(Icons.Default.Close, "Clear search") { onQuery("") }
            else if (active) Tool(Icons.Default.Close, "Return to Inbox", onClick = clear)
            else Icon(Icons.Default.Search, null)
        })
}

private val symbols = FontFamily(Font(R.font.keeper_symbols))

@Composable
private fun DrawerItem(name: String, icon: String, selected: Boolean = false, onClick: () -> Unit) {
    NavigationDrawerItem(label = { Text(name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        selected = selected, onClick = onClick,
        colors = NavigationDrawerItemDefaults.colors(selectedContainerColor = MaterialTheme.colorScheme.primaryContainer,
            selectedTextColor = MaterialTheme.colorScheme.onPrimaryContainer,
            selectedIconColor = MaterialTheme.colorScheme.onPrimaryContainer), icon = {
            Text(icon, Modifier.clearAndSetSemantics {}, fontFamily = symbols, fontSize = 23.sp,
                letterSpacing = 0.sp, maxLines = 1)
        })
}

@Composable
fun LibraryDrawer(app: KeeperApp, filter: Filter, chosen: List<String>, catalog: Map<String, String>,
                  draftCount: Int, pending: Int, status: String?, select: (Filter) -> Unit,
                  tag: (String) -> Unit, tags: () -> Unit, drafts: () -> Unit, settings: () -> Unit,
                  readyVersion: String?, updates: () -> Unit) {
    val resources = LocalContext.current.resources
    val icons = remember { resources.getStringArray(R.array.symbols).toSet() }
    val connected = app.connection().valid
    val names = remember(catalog) { catalog.keys.filterNot { it.equals("TODO", true) }.sortedBy { it.lowercase() } }
    ModalDrawerSheet(drawerContainerColor = MaterialTheme.colorScheme.surface) {
        LazyColumn(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            item { Text("Keeper", Modifier.padding(16.dp), style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold) }
            items(Filter.views + listOf(Filter.Pins, Filter.Untagged, Filter.Links, Filter.Duplicates)) { view ->
                val icon = when (view) {
                    Filter.Inbox -> "notes"
                    Filter.Tasks -> "check_circle"
                    Filter.Archive -> "archive"
                    Filter.Sight -> "visibility"
                    Filter.Trash -> "delete"
                    Filter.All -> "library_books"
                    Filter.Pins -> "push_pin"
                    Filter.Pending -> "cloud"
                    Filter.Links -> "link"
                    Filter.Untagged -> "label_off"
                    Filter.Duplicates -> "content_copy"
                }
                DrawerItem(view.title, icon, view == filter && chosen.isEmpty()) { select(view) }
            }
            if (draftCount > 0) item { DrawerItem("Drafts ($draftCount)", "edit", onClick = drafts) }
            if (pending > 0 || filter == Filter.Pending) item {
                DrawerItem("Unsynced ($pending)", "cloud", filter == Filter.Pending) { select(Filter.Pending) }
            }
            item {
                HorizontalDivider(Modifier.padding(vertical = 6.dp))
                Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Tags", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                    Tool(ImageVector.vectorResource(R.drawable.ic_label), "Filter by tags",
                        active = chosen.size > 1, onClick = tags)
                }
            }
            items(names) { name ->
                DrawerItem(name, catalog[name]?.takeIf { it in icons } ?: "label", name in chosen) { tag(name) }
            }
        }
        HorizontalDivider()
        if (connected || readyVersion != null) {
            Box(Modifier.padding(horizontal = 12.dp)) {
                DrawerItem(readyVersion?.let { "Update to $it" } ?: "App updates", "update",
                    selected = readyVersion != null, onClick = updates)
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (connected) {
                val last = app.settings.getLong("last", 0)
                Column(Modifier.weight(1f).clickable { app.sync() }.padding(start = 12.dp)) {
                    Text("Sync now", style = MaterialTheme.typography.titleSmall)
                    Text(status ?: if (last == 0L) "Waiting to sync" else "Synced " + DateUtils.getRelativeTimeSpanString(last),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else TextButton(modifier = Modifier.weight(1f), onClick = settings) { Text("Connect to Keeper") }
            Tool(Icons.Default.Settings, "Connection settings", onClick = settings)
        }
    }
}
