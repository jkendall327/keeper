package dev.keeper.mobile

import android.content.Intent
import android.os.Bundle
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.vectorResource
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.mapLatest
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
    fun showTag(tag: String) {
        filter = Filter.All
        query = ""
        chosen = arrayListOf(tag)
        selected = null
    }
    val scroll = key(filter, query, chosen) { rememberLazyListState() }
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
            LibraryBar(app, query, { query = it }, filter, { filter = it },
                chosen.isNotEmpty(), { tagDialog = true }, draftCount, { draftDialog = true },
                connected, pending, status, settings = { pairing = true }, unsynced = {
                    filter = Filter.Pending
                    chosen = arrayListOf()
                    query = ""
                })
            if (chosen.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                chosen.forEach { tag ->
                    InputChip(selected = true, onClick = { chosen = ArrayList(chosen - tag) }, label = { Text(tag) },
                        trailingIcon = { Icon(Icons.Default.Close, "Remove $tag", Modifier.size(16.dp)) })
                }
            }
            key(filter, query, chosen) {
                val visible = remember(all) {
                    val search = query.trim()
                    all.filter { it.matches(filter, search, chosen) }
                }
                if (notes == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                else if (visible.isEmpty()) {
                    Column(Modifier.fillMaxWidth().padding(top = 58.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(if (query.isNotBlank() || chosen.isNotEmpty()) "No matching notes" else "No notes here yet",
                            style = MaterialTheme.typography.titleMedium)
                        if (!connected) TextButton(onClick = { pairing = true }) { Text("Connect to Keeper") }
                    }
                } else LazyColumn(state = scroll, contentPadding = PaddingValues(bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(visible, key = { it.id }) { note ->
                        NoteCard(app, note) { selected = note.id }
                    }
                }
            }
        }
    }
    if (pairing) PairDialog(app) { pairing = false }
}

@Composable
private fun NoteCard(app: KeeperApp, note: Note, open: () -> Unit) {
    val content = remember(note) { note.content(app.store.mediaDir) }
    val text = content.body.trim()
    val full = content.imageOnly
    val details = note.details()
    Surface(onClick = open, shape = RoundedCornerShape(18.dp)) {
        Column(Modifier.fillMaxWidth()) {
            if (full) content.images.forEach { NotePicture(app, it, Modifier.padding(6.dp)) }
            if (!full || note.title.isNotBlank() || details.isNotEmpty() || note.pinned) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = if (full) 8.dp else 13.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        if (note.title.isNotBlank()) Text(note.title, maxLines = 2,
                            overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
                        if (text.isNotEmpty()) Text(text.take(500), maxLines = 4, overflow = TextOverflow.Ellipsis)
                        if (details.isNotEmpty()) Metadata(details)
                    }
                    if (!full) content.images.firstOrNull()?.let {
                        NotePicture(app, it, Modifier.padding(start = 10.dp).size(72.dp)
                            .clip(RoundedCornerShape(10.dp)), thumbnail = true)
                    }
                    if (note.pinned) Icon(pinIcon(true), "Pinned", Modifier.align(Alignment.Top)
                        .padding(start = 8.dp).size(19.dp), tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

private fun Note.details(includeDate: Boolean = false) = buildList {
    if (issue != null) add("Needs review") else if (pending) add("On phone only")
    if (trashed) add("Trash") else if (archived) add("Archived")
    if (inSight) add("In sight")
    if (includeDate) add(updated.take(10)) else addAll(tags)
}.joinToString("  ·  ")

@Composable
private fun Metadata(details: String) {
    Text(details, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium,
        maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun Reader(app: KeeperApp, note: Note, options: List<String>, showTag: (String) -> Unit, close: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var editingTags by rememberSaveable { mutableStateOf(false) }
    val content = remember(note) { note.content(app.store.mediaDir) }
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
    val archive = when {
        note.todo -> if (note.archived) "Reopen TODO" else "Complete TODO"
        note.archived -> "Unarchive"
        else -> "Archive"
    }
    Scaffold { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 16.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Tool(Icons.AutoMirrored.Filled.ArrowBack, "Back", onClick = close)
                Spacer(Modifier.weight(1f))
                if (note.issue == null) {
                    if (note.trashed) {
                        Tool(ImageVector.vectorResource(R.drawable.ic_restore), "Restore", !busy) {
                            save(note.copy(trashed = false), true)
                        }
                    } else {
                        Tool(Icons.Default.Edit, "Edit note", !busy) {
                            context.startActivity(Intent(context, EditActivity::class.java).putExtra("edit", note.id))
                        }
                        Tool(ImageVector.vectorResource(R.drawable.ic_label), "Edit tags", !busy) { editingTags = true }
                        Tool(pinIcon(note.pinned), if (note.pinned) "Unpin" else "Pin", !busy, note.pinned) {
                            save(note.copy(pinned = !note.pinned))
                        }
                        val archiveIcon = when {
                            note.todo && !note.archived -> R.drawable.ic_done
                            note.archived -> R.drawable.ic_unarchive
                            else -> R.drawable.ic_archive
                        }
                        Tool(ImageVector.vectorResource(archiveIcon), archive, !busy) {
                            save(note.copy(archived = !note.archived), true)
                        }
                        Tool(Icons.Default.Delete, "Move to trash", !busy) {
                            save(note.copy(trashed = true), true)
                        }
                    }
                }
            }
            if (error) Text("Couldn’t save changes", color = MaterialTheme.colorScheme.error)
            if (note.issue != null) Recovery(app, note, close)
            if (note.tags.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState())) {
                note.tags.forEach { tag -> TextButton(onClick = { showTag(tag) }) { Text(tag) } }
            }
            Column(Modifier.verticalScroll(rememberScrollState()).padding(8.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (note.title.isNotEmpty()) Text(note.title, style = MaterialTheme.typography.headlineSmall)
                        if (content.body.isNotBlank()) MarkdownBody(note, content.body, !note.trashed && note.issue == null && !busy) {
                            save(it)
                        }
                    }
                }
                content.images.forEach {
                    NotePicture(app, it, zoomable = true)
                    if (it is NoteImage.Reddit) {
                        val uri = androidx.compose.ui.platform.LocalUriHandler.current
                        TextButton(onClick = { uri.openUri(it.url) }) { Text("Open original") }
                    }
                }
                Metadata(note.details(includeDate = true))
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
