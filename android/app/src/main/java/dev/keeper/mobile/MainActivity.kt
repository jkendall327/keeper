package dev.keeper.mobile

import android.content.Intent
import android.os.Bundle
import android.text.format.DateUtils
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.mapLatest
import java.io.File
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val app get() = application as KeeperApp
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { KeeperTheme { Library(app) } }
    }
    override fun onStart() {
        super.onStart()
        app.sync()
    }
}

@Composable
fun KeeperTheme(content: @Composable () -> Unit) {
    val colors = if (isSystemInDarkTheme()) darkColorScheme(
        primary = Color(0xffbfc2ff), background = Color(0xff14151d),
        surface = Color(0xff1f202b), primaryContainer = Color(0xff3a408b)
    ) else lightColorScheme(
        primary = Color(0xff494fc8), background = Color(0xfff5f6fc),
        surface = Color.White, primaryContainer = Color(0xffe2e4ff)
    )
    MaterialTheme(colorScheme = colors, content = content)
}

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
@Composable
private fun Library(app: KeeperApp) {
    var draftCount by remember { mutableIntStateOf(app.drafts.all.size) }
    DisposableEffect(app) {
        val listener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { prefs, _ ->
            draftCount = prefs.all.size
        }
        app.drafts.registerOnSharedPreferenceChangeListener(listener)
        onDispose { app.drafts.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val context = LocalContext.current
    val records = remember { app.store.changes.mapLatest {
        kotlinx.coroutines.withContext(Dispatchers.IO) { app.store.notes() }
    } }
    val notes by records.collectAsStateWithLifecycle(initialValue = null)
    val status by app.status.collectAsStateWithLifecycle()
    var pairing by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(Filter.Inbox) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val all = notes.orEmpty()
    val pending = remember(all) { all.count { it.pending } }
    val current = all.find { it.id == selected }
    var chosen by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    var tagDialog by rememberSaveable { mutableStateOf(false) }
    var draftDialog by rememberSaveable { mutableStateOf(false) }
    val options by produceState<List<String>>(emptyList(), all) {
        value = withContext(Dispatchers.IO) { (app.store.tagNames() + all.flatMap { it.tags }).distinct() }
    }
    val visible = remember(all, query, filter, chosen) {
        val search = query.trim()
        all.filter { it.matches(filter, search, chosen) }
    }
    fun showTag(tag: String) {
        filter = Filter.All
        query = ""
        chosen = arrayListOf(tag)
        selected = null
    }
    val close = { selected = null }
    if (current != null) {
        BackHandler(onBack = close)
        key(current.id) { Reader(app, current, options, ::showTag, close) }
        return
    }
    if (tagDialog) TagPicker(options, chosen, false, { tagDialog = false }) {
        if (it.isNotEmpty() && chosen.isEmpty() && filter == Filter.Inbox) filter = Filter.All
        chosen = ArrayList(it)
        tagDialog = false
    }
    if (draftDialog) AlertDialog(onDismissRequest = { draftDialog = false }, title = { Text("Drafts") }, text = {
        LazyColumn {
            items(app.drafts.all.entries.toList()) { (id, value) ->
                val data = JSONObject(value.toString())
                val label = data.optString("title").ifBlank { data.optString("body").ifBlank { "Image draft" } }
                Text(label, Modifier.fillMaxWidth().clickable {
                    draftDialog = false
                    context.startActivity(Intent(context, EditActivity::class.java).putExtra("draft", id))
                }.padding(vertical = 14.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }, confirmButton = { TextButton(onClick = { draftDialog = false }) { Text("Close") } })
    val connected = app.connection().valid
    Scaffold(floatingActionButton = {
        ExtendedFloatingActionButton(
            text = { Text(if (filter == Filter.Tasks) "New TODO" else "New note") },
            icon = { Icon(Icons.Default.Add, null) },
            containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary,
            onClick = {
                val tags = if (filter == Filter.Tasks && chosen.none { it.equals("TODO", true) }) chosen + "TODO" else chosen
                context.startActivity(Intent(context, EditActivity::class.java)
                    .putStringArrayListExtra("tags", ArrayList(tags)))
            })
    }) { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 18.dp)) {
            Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Keeper", Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold, letterSpacing = (-1).sp)
                if (draftCount > 0) TextButton(onClick = { draftDialog = true }) { Text("Drafts ($draftCount)") }
                if (connected) IconButton(onClick = { app.sync() }) { Icon(Icons.Default.Refresh, "Sync now") }
                IconButton(onClick = { pairing = true }) { Icon(Icons.Default.Settings, "Connection settings") }
            }
            val last = app.settings.getLong("last", 0)
            val detail = if (!connected) "Connect to Keeper" else status ?: if (last == 0L) "Waiting to sync"
                else "Synced " + DateUtils.getRelativeTimeSpanString(last)
            Text((if (pending > 0) "$pending on phone only  ·  " else "") + detail,
                Modifier.clickable { if (!connected || status?.contains("key") == true) pairing = true
                        else if (pending > 0) { filter = Filter.Pending; chosen = arrayListOf(); query = "" }
                        else app.sync() }
                    .padding(vertical = 6.dp), color = MaterialTheme.colorScheme.primary,
                style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(),
                placeholder = { Text("Search " + filter.title.lowercase()) }, singleLine = true,
                leadingIcon = { Icon(Icons.Default.Search, null) },
                trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = "" }) {
                    Icon(Icons.Default.Close, "Clear search")
                } }, shape = RoundedCornerShape(20.dp))
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = chosen.isNotEmpty(), onClick = { tagDialog = true },
                    label = { Text(if (chosen.isEmpty()) "Tags ▾" else "Tags (${chosen.size}) ▾") })
                Filter.entries.filter { it != Filter.Pending || pending > 0 || filter == it }.forEach { tab ->
                    FilterChip(selected = filter == tab, onClick = { filter = tab }, label = { Text(tab.title) })
                }
            }
            if (chosen.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                chosen.forEach { tag ->
                    InputChip(selected = true, onClick = { chosen = ArrayList(chosen - tag) }, label = { Text(tag) },
                        trailingIcon = { Icon(Icons.Default.Close, "Remove $tag", Modifier.size(16.dp)) })
                }
            }
            if (notes == null) LinearProgressIndicator(Modifier.fillMaxWidth())
            else if (visible.isEmpty()) {
                Column(Modifier.fillMaxWidth().padding(top = 58.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(if (query.isNotBlank()) "No matching notes" else "No notes here yet",
                        style = MaterialTheme.typography.titleMedium)
                    if (!connected) TextButton(onClick = { pairing = true }) { Text("Connect to Keeper") }
                }
            }
            key(filter, query, chosen) {
                LazyColumn(contentPadding = PaddingValues(bottom = 96.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(visible, key = { it.id }) { note ->
                        Surface(onClick = { selected = note.id }, shape = RoundedCornerShape(18.dp)) {
                            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    if (note.title.isNotEmpty()) Text(note.title, maxLines = 2,
                                        overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
                                    if (note.text.isNotBlank()) Text(note.text.take(500), maxLines = 4, overflow = TextOverflow.Ellipsis)
                                    Metadata(note)
                                }
                                note.images(app).firstOrNull()?.let {
                                    if (available(app, it)) AsyncImage(it, "Attachment", Modifier.padding(start = 10.dp).size(72.dp)
                                        .clip(RoundedCornerShape(10.dp)), contentScale = ContentScale.Crop)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if (pairing) PairDialog(app) { pairing = false }
}

@Composable
private fun available(app: KeeperApp, file: File): Boolean {
    val present = remember(file) { app.store.mediaChanges.map { file.exists() }.distinctUntilChanged() }
    return present.collectAsStateWithLifecycle(initialValue = file.exists()).value
}

private fun Note.images(app: KeeperApp) = (files + mediaIds).map { File(app.store.mediaDir, it) }

@Composable
private fun Metadata(note: Note) {
    val parts = buildList {
        if (note.issue != null) add("Needs review") else if (note.pending) add("On phone only")
        if (note.trashed) add("Trash") else if (note.archived) add("Archived")
        if (note.inSight) add("In sight")
        if (note.pinned) add("Pinned")
        addAll(note.tags)
        add(note.updated.take(10))
    }
    Text(parts.joinToString("  ·  "), color = MaterialTheme.colorScheme.primary,
        style = MaterialTheme.typography.labelMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun Reader(app: KeeperApp, note: Note, options: List<String>, showTag: (String) -> Unit, close: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var editingTags by rememberSaveable { mutableStateOf(false) }
    var trash by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    fun save(next: Note, leave: Boolean = false) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { app.store.edit(note, next) }
                app.sync()
                if (leave) close()
            } catch (_: Exception) { error = true } finally { busy = false }
        }
    }
    if (editingTags) TagPicker(options + "TODO", note.tags, true, { editingTags = false }) {
        editingTags = false
        save(note.copy(tags = it))
    }
    if (trash) AlertDialog(onDismissRequest = { trash = false }, title = { Text("Move to trash?") },
        confirmButton = { TextButton(onClick = { trash = false; save(note.copy(trashed = true), true) }) { Text("Move to trash") } },
        dismissButton = { TextButton(onClick = { trash = false }) { Text("Cancel") } })
    val archive = when {
        note.todo -> if (note.archived) "Reopen TODO" else "Complete TODO"
        note.archived -> "Unarchive"
        else -> "Archive"
    }
    Scaffold { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = close) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                Box(Modifier.weight(1f)) { Metadata(note) }
                if (!note.trashed && note.issue == null) IconButton(onClick = {
                    context.startActivity(Intent(context, EditActivity::class.java).putExtra("edit", note.id))
                }) { Icon(Icons.Default.Edit, "Edit note") }
            }
            if (error) Text("Couldn’t save changes", color = MaterialTheme.colorScheme.error)
            if (note.issue != null) Recovery(app, note, close)
            else Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (note.trashed) AssistChip(onClick = { save(note.copy(trashed = false), true) },
                    enabled = !busy, label = { Text("Restore") })
                else {
                    AssistChip(onClick = { editingTags = true }, enabled = !busy, label = { Text("Tags") })
                    AssistChip(onClick = { save(note.copy(archived = !note.archived), true) },
                        enabled = !busy, label = { Text(archive) })
                    AssistChip(onClick = { save(note.copy(pinned = !note.pinned)) },
                        enabled = !busy, label = { Text(if (note.pinned) "Unpin" else "Pin") })
                    AssistChip(onClick = { trash = true }, enabled = !busy, label = { Text("Trash") })
                }
            }
            if (note.tags.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState())) {
                note.tags.forEach { tag -> TextButton(onClick = { showTag(tag) }) { Text(tag) } }
            }
            Column(Modifier.verticalScroll(rememberScrollState()).padding(8.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (note.title.isNotEmpty()) Text(note.title, style = MaterialTheme.typography.headlineSmall)
                        if (note.text.isNotEmpty()) MarkdownBody(note, !note.trashed && note.issue == null && !busy) {
                            save(it)
                        }
                    }
                }
                note.images(app).forEach {
                    if (available(app, it)) Attachment(it)
                    else Text("Image waiting to download")
                }
            }
        }
    }
}

@Composable
private fun PairDialog(app: KeeperApp, dismiss: () -> Unit) {
    val old = app.connection()
    var origin by remember { mutableStateOf(old.url) }
    var token by remember { mutableStateOf("") }
    val connection = Connection(origin.trim().trimEnd('/'), token.trim().replace(" ", ""))
    AlertDialog(onDismissRequest = dismiss, title = { Text("Connect to Keeper") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Text("Your notes stay on this phone while the server is unreachable.")
                OutlinedTextField(origin, { origin = it }, label = { Text("Server HTTPS address") },
                    singleLine = true, enabled = !old.valid && BuildConfig.DEFAULT_ORIGIN.isEmpty())
                OutlinedTextField(token, { token = it }, label = { Text("Pairing key") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                    visualTransformation = PasswordVisualTransformation(), singleLine = true)
            }
        }, confirmButton = {
            TextButton(enabled = connection.valid, onClick = {
                app.settings.edit().putString("origin", connection.url).putString("token", connection.key).apply()
                app.periodic()
                app.sync()
                dismiss()
            }) { Text("Connect") }
        }, dismissButton = { TextButton(onClick = dismiss) { Text("Cancel") } })
}

@Composable
private fun Recovery(app: KeeperApp, note: Note, close: () -> Unit) {
    var compare by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Button(onClick = { compare = true }) {
        Text(if (note.issue == 409) "Review conflicting changes" else "Review failed upload")
    }
    if (!compare) return
    var loaded by remember { mutableStateOf(false) }
    val remote by produceState<Note?>(null) {
        value = withContext(Dispatchers.IO) { app.store.serverNote(note.id) }
        loaded = true
    }
    fun resolve(choice: Store.Resolution?) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    if (choice == null) app.store.retry(note.id) else app.store.resolve(note, remote, choice)
                }
                app.sync()
                compare = false
                close()
            } catch (_: Exception) { failure = true } finally { busy = false }
        }
    }
    AlertDialog(onDismissRequest = { compare = false }, title = { Text("Review changes") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!loaded) LinearProgressIndicator()
            else {
                Text("On this phone", fontWeight = FontWeight.Bold)
                Text(listOf(note.title, note.body, note.tags.joinToString()).filter(String::isNotEmpty).joinToString("\n"))
                HorizontalDivider()
                Text("Last server copy", fontWeight = FontWeight.Bold)
                val server = remote
                if (server == null) Text("No copy available")
                else Text(listOf(if (server.trashed) "In trash" else "", server.title, server.body,
                    server.tags.joinToString()).filter(String::isNotEmpty).joinToString("\n"))
                if (failure) Text("Couldn’t save your choice. Refresh and try again.")
                if (server != null) {
                    if (!server.trashed) TextButton(enabled = !busy, onClick = { resolve(Store.Resolution.MINE) }) {
                        Text("Use mine")
                    }
                    TextButton(enabled = !busy, onClick = { resolve(Store.Resolution.SERVER) }) {
                        Text("Discard my changes")
                    }
                }
                TextButton(enabled = !busy, onClick = { resolve(Store.Resolution.BOTH) }) {
                    Text(if (server == null) "Save as a new note" else "Keep both")
                }
                TextButton(enabled = !busy, onClick = { resolve(null) }) { Text("Retry upload") }
            }
        }
    }, confirmButton = { TextButton(onClick = { compare = false }) { Text("Cancel") } })
}
