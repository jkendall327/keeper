package dev.keeper.mobile

import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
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
fun LibraryBar(app: KeeperApp, query: String, onQuery: (String) -> Unit,
               filter: Filter, select: (Filter) -> Unit, hasTags: Boolean, tags: () -> Unit,
               draftCount: Int, drafts: () -> Unit, connected: Boolean, pending: Int,
               status: String?, settings: () -> Unit, unsynced: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(query, onQuery, Modifier.weight(1f),
            placeholder = { Text("Search " + filter.title.lowercase(), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            singleLine = true, leadingIcon = { Icon(Icons.Default.Search, null) },
            trailingIcon = if (query.isEmpty()) null else ({
                IconButton(onClick = { onQuery("") }) { Icon(Icons.Default.Close, "Clear search") }
            }), shape = RoundedCornerShape(20.dp))
        Tool(ImageVector.vectorResource(R.drawable.ic_label), "Filter by tags", active = hasTags, onClick = tags)
        val pins = filter == Filter.Pins
        Tool(pinIcon(pins), if (pins) "Show inbox" else "Show pinned notes", active = pins) {
            select(if (pins) Filter.Inbox else Filter.Pins)
        }
        Box {
            BadgedBox(badge = { if (draftCount > 0) Badge { Text(draftCount.toString()) } }) {
                Tool(Icons.Default.MoreVert, "More options") { menu = true }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (draftCount > 0) DropdownMenuItem(text = { Text("Drafts ($draftCount)") },
                    leadingIcon = { Icon(Icons.Default.Edit, null) }, onClick = { menu = false; drafts() })
                if (connected) DropdownMenuItem(text = {
                    Column {
                        Text("Sync now")
                        val last = app.settings.getLong("last", 0)
                        Text(status ?: if (last == 0L) "Waiting to sync" else "Synced " + DateUtils.getRelativeTimeSpanString(last),
                            style = MaterialTheme.typography.labelSmall)
                    }
                }, leadingIcon = { Icon(Icons.Default.Refresh, null) }, onClick = { menu = false; app.sync() })
                DropdownMenuItem(text = { Text("Connection settings") },
                    leadingIcon = { Icon(Icons.Default.Settings, null) }, onClick = { menu = false; settings() })
            }
        }
    }
    if (!connected || pending > 0 || status != null && status != "Syncing…" || filter == Filter.Pending) {
        val detail = when {
            !connected -> "Connect to Keeper"
            status != null -> status
            else -> "Unsynced"
        }
        Text((if (pending > 0) "$pending on phone only  ·  " else "") + detail,
            Modifier.clickable {
                if (!connected || status?.contains("key") == true) settings()
                else if (pending > 0) unsynced()
                else app.sync()
            }.padding(vertical = 5.dp), color = MaterialTheme.colorScheme.primary,
            style = MaterialTheme.typography.bodyMedium)
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).selectableGroup(),
        horizontalArrangement = Arrangement.SpaceBetween) {
        Filter.strip.forEach { tab ->
            val selected = filter == tab
            Box(Modifier.selectable(selected, role = Role.Tab, onClick = { select(tab) })
                .sizeIn(minWidth = 48.dp, minHeight = 48.dp), contentAlignment = Alignment.Center) {
                Surface(shape = RoundedCornerShape(10.dp),
                    color = if (selected) MaterialTheme.colorScheme.primaryContainer else androidx.compose.ui.graphics.Color.Transparent) {
                    Text(tab.title, Modifier.padding(horizontal = 7.dp, vertical = 7.dp),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium)
                }
            }
        }
    }
}
