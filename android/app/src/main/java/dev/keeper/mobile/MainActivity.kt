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

private enum class Filter(val title: String) { Inbox("Inbox"), Tasks("TODO"), Pins("Pinned"), Archive("Archive") }

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
@Composable
private fun Library(app: KeeperApp) {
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
    val visible = remember(all, query, filter) {
        val search = query.trim()
        all.filter {
            val included = when (filter) {
                Filter.Inbox -> !it.archived
                Filter.Tasks -> !it.archived && it.todo
                Filter.Pins -> !it.archived && it.pinned
                Filter.Archive -> it.archived
            }
            included && (search.isEmpty() || it.body.contains(search, true) ||
                it.title.contains(search, true) || it.tags.any { tag -> tag.contains(search, true) })
        }
    }
    val close = { selected = null }
    if (current != null) {
        BackHandler(onBack = close)
        Reader(app, current, close)
        return
    }
    val connected = app.connection().valid
    Scaffold(floatingActionButton = {
        ExtendedFloatingActionButton(
            text = { Text(if (filter == Filter.Tasks) "New TODO" else "New note") },
            icon = { Icon(Icons.Default.Add, null) },
            containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary,
            onClick = { context.startActivity(Intent(context, CaptureActivity::class.java)
                .putExtra("todo", filter == Filter.Tasks)) })
    }) { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 18.dp)) {
            Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Keeper", Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold, letterSpacing = (-1).sp)
                if (connected) IconButton(onClick = { app.sync() }) { Icon(Icons.Default.Refresh, "Sync now") }
                IconButton(onClick = { pairing = true }) { Icon(Icons.Default.Settings, "Connection settings") }
            }
            val last = app.settings.getLong("last", 0)
            val detail = if (!connected) "Connect to Keeper" else status ?: if (last == 0L) "Waiting to sync"
                else "Synced " + DateUtils.getRelativeTimeSpanString(last)
            Text((if (pending > 0) "$pending on phone only  ·  " else "") + detail,
                Modifier.clickable { if (!connected || status?.contains("key") == true) pairing = true else app.sync() }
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
                Filter.entries.forEach { tab ->
                    FilterChip(selected = filter == tab, onClick = { filter = tab }, label = { Text(tab.title) })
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
            key(filter, query) {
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
        if (note.pending) add("On phone only")
        if (note.pinned) add("Pinned")
        addAll(note.tags)
        add(note.updated.take(10))
    }
    Text(parts.joinToString("  ·  "), color = MaterialTheme.colorScheme.primary,
        style = MaterialTheme.typography.labelMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun Reader(app: KeeperApp, note: Note, close: () -> Unit) {
    Scaffold { padding ->
        Column(Modifier.padding(padding).padding(horizontal = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = close) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") }
                Metadata(note)
            }
            Column(Modifier.verticalScroll(rememberScrollState()).padding(8.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                SelectionContainer {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (note.title.isNotEmpty()) Text(note.title, style = MaterialTheme.typography.headlineSmall)
                        val primary = MaterialTheme.colorScheme.primary
                        val text = note.text
                        if (text.isNotEmpty()) Text(remember(text, primary) {
                            buildAnnotatedString {
                                append(text)
                                Regex("""https?://[^\s<>]+""").findAll(text).forEach {
                                    val url = it.value.trimEnd(')', '.', ',', ']', ';')
                                    addLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = primary))),
                                        it.range.first, it.range.first + url.length)
                                }
                            }
                        }, fontSize = 18.sp, lineHeight = 27.sp)
                    }
                }
                note.images(app).forEach {
                    if (available(app, it)) AsyncImage(it, "Attachment", Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth)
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
