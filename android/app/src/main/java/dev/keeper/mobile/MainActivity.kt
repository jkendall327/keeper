package dev.keeper.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
    val background = colorResource(R.color.window_background)
    val colors = if (isSystemInDarkTheme()) darkColorScheme(
        primary = Color(0xffbfc2ff), background = background,
        surface = Color(0xff1f202b), surfaceContainerHigh = Color(0xff2c2d3e), primaryContainer = Color(0xff3a408b)
    ) else lightColorScheme(
        primary = Color(0xff494fc8), background = background,
        surface = Color.White, surfaceContainerHigh = Color(0xffe6e7f6), primaryContainer = Color(0xffe2e4ff)
    )
    MaterialTheme(colorScheme = colors, content = content)
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun NoteCard(app: KeeperApp, note: Note, modifier: Modifier, selected: Boolean, selecting: Boolean,
             select: () -> Unit, toggle: (Int) -> Unit, complete: () -> Unit, open: () -> Unit) {
    val content = remember(note) { note.content(app.store.mediaDir) }
    val full = content.imageOnly
    val details = note.details()
    val colors = MaterialTheme.colorScheme
    val outline = if (selected) colors.primary else if (isSystemInDarkTheme())
        Color(0xffecedff).copy(alpha = 0.38f) else colors.onSurface.copy(alpha = 0.26f)
    Surface(modifier = modifier, shape = RoundedCornerShape(14.dp),
        color = if (selected) colors.primaryContainer else colors.surface,
        border = BorderStroke(if (selected) 2.dp else 1.dp, outline)) {
        Column(Modifier.fillMaxWidth().semantics { this.selected = selected }.combinedClickable(
            onClick = if (selecting) select else open,
            onLongClickLabel = "Select note", onLongClick = if (note.issue == null) select else null)) {
            if (full) content.images.forEach { NotePicture(app, it) }
            if (!full || note.title.isNotBlank() || details.isNotEmpty() || note.pinned || selected) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = if (full) 8.dp else 13.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (note.todo && !selecting && !note.trashed && note.issue == null) {
                        Checkbox(note.archived, { complete() }, Modifier.align(Alignment.Top).semantics {
                            contentDescription = if (note.archived) "Reopen TODO" else "Complete TODO"
                        })
                    }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        if (note.title.isNotBlank()) Text(note.title, maxLines = 2,
                            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                        if (content.body.isNotBlank()) MarkdownPreview(content.body,
                            !selecting && !note.trashed && note.issue == null, toggle)
                        if (details.isNotEmpty()) Metadata(details)
                    }
                    if (!full) content.images.firstOrNull()?.let {
                        NotePicture(app, it, Modifier.padding(start = 10.dp).size(72.dp)
                            .clip(RoundedCornerShape(10.dp)), thumbnail = true)
                    }
                    if (selected) Icon(Icons.Default.CheckCircle, "Selected", tint = colors.primary)
                    else if (note.pinned) Icon(pinIcon(true), "Pinned", Modifier.align(Alignment.Top)
                        .padding(start = 8.dp).size(19.dp), tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

private fun Note.details(includeDate: Boolean = false) = buildList {
    if (issue != null) add("Needs review") else if (includeDate && pending) add("On phone only")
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
fun Reader(app: KeeperApp, note: Note, options: List<String>, showTag: (String) -> Unit, close: () -> Unit,
           action: (NoteAction) -> Unit) {
    val context = LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    val scope = rememberCoroutineScope()
    var editingTags by rememberSaveable { mutableStateOf(false) }
    val content = remember(note) { note.content(app.store.mediaDir) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    fun save(next: Note) {
        if (busy) return
        busy = true
        error = false
        scope.launch {
            try {
                withContext(Dispatchers.IO) { app.store.edit(note, next) }
                app.sync()
                view.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY)
            } catch (_: Exception) { error = true } finally { busy = false }
        }
    }
    if (editingTags) TagPicker(options + "TODO", note.tags, { editingTags = false }) {
        editingTags = false
        save(note.copy(tags = it))
    }
    val archive = when {
        note.todo -> if (note.archived) "Reopen TODO" else "Complete TODO"
        note.archived -> "Unarchive"
        else -> "Archive"
    }
    Scaffold(bottomBar = {
        BottomAppBar {
            Tool(Icons.AutoMirrored.Filled.ArrowBack, "Back", onClick = close)
            Spacer(Modifier.weight(1f))
            if (note.issue == null) {
                if (note.trashed) {
                    Tool(ImageVector.vectorResource(R.drawable.ic_restore), "Restore", !busy) {
                        action(NoteAction.Restore)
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
                        action(if (note.archived) NoteAction.Unarchive else NoteAction.Archive)
                    }
                    Tool(Icons.Default.Delete, "Move to trash", !busy) {
                        action(NoteAction.Trash)
                    }
                }
            }
        }
    }) { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 16.dp)) {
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
fun PairDialog(app: KeeperApp, dismiss: () -> Unit) {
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
