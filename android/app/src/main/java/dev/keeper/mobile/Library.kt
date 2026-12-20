package dev.keeper.mobile

import android.content.Intent
import android.view.HapticFeedbackConstants
import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private data class LibraryData(val notes: List<Note>, val catalog: Map<String, String>)

// Keep the visible order stable through local edits and acknowledgements. New
// arrivals still go to the front and pins stay above unpinned notes.
internal class LibraryOrder {
    private var order = emptyMap<String, Int>()
    fun arrange(notes: List<Note>): List<Note> {
        val sorted = notes.sortedWith(compareByDescending<Note> { it.pinned }.thenBy { order[it.id] ?: -1 })
        order = sorted.mapIndexed { i, note -> note.id to i }.toMap()
        return sorted
    }
}

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class, ExperimentalSharedTransitionApi::class)
@Composable
fun Library(app: KeeperApp) {
    var draftCount by remember { mutableIntStateOf(app.drafts.all.size) }
    DisposableEffect(app) {
        val listener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { prefs, _ ->
            draftCount = prefs.all.size
        }
        app.drafts.registerOnSharedPreferenceChangeListener(listener)
        onDispose { app.drafts.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val snackbar = remember { SnackbarHostState() }
    val records = remember {
        val order = LibraryOrder()
        app.store.changes.mapLatest {
            withContext(Dispatchers.IO) {
                val notes = order.arrange(app.store.notes())
                val catalog = app.store.tagCatalog().toMutableMap()
                notes.forEach { note -> note.tags.forEach { catalog.putIfAbsent(it, "label") } }
                LibraryData(notes, catalog)
            }
        }
    }
    val data by records.collectAsStateWithLifecycle(initialValue = null)
    val status by app.status.collectAsStateWithLifecycle()
    val update by app.updates.state.collectAsStateWithLifecycle()
    var showUpdates by rememberSaveable { mutableStateOf(false) }
    var pairing by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(Filter.Inbox) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var chosen by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    var tagDialog by rememberSaveable { mutableStateOf(false) }
    var draftDialog by rememberSaveable { mutableStateOf(false) }
    var marked by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    val all = data?.notes.orEmpty()
    val catalog = data?.catalog.orEmpty()
    val options = remember(catalog) { catalog.keys.toList() }
    val pending = remember(all) { all.count { it.pending } }
    val attention = update.phase == UpdatePhase.Ready || remember(all) { all.any { it.issue != null } } ||
        status == "Check pairing key" || status == "Device not allowed" || !app.connection().valid
    // Read the results as state inside the animated list, so it never holds
    // a previous snapshot while the search field is being updated.
    var tagging by remember { mutableStateOf<List<Note>?>(null) }
    val inView by remember { derivedStateOf { data?.notes.orEmpty().libraryView(filter) } }
    val visible by remember {
        derivedStateOf {
            val search = query.trim()
            val tags = chosen
            if (search.isEmpty() && tags.isEmpty()) inView else inView.filter { it.matchesSearch(search, tags) }
        }
    }
    val selection by remember {
        derivedStateOf {
            val ids = marked.toHashSet()
            if (ids.isEmpty()) emptyList() else visible.filter { it.id in ids && it.issue == null }
        }
    }
    val scroll = key(filter, query, chosen) { rememberLazyListState() }
    var hideSearch by rememberSaveable(filter, query, chosen) { mutableStateOf(false) }
    fun navigate(to: Filter, tags: List<String> = emptyList()) {
        focus.clearFocus()
        selected = null
        marked = arrayListOf()
        filter = to
        chosen = ArrayList(tags)
        query = ""
        hideSearch = false
    }
    fun afterDrawer(action: () -> Unit) {
        scope.launch { drawer.close() }
        action()
    }
    fun showTag(tag: String) = navigate(Filter.All, listOf(tag))
    fun select(note: Note) {
        if (note.issue != null) return
        if (selection.any { it.trashed != note.trashed }) return
        marked = ArrayList(if (note.id in marked) marked - note.id else marked + note.id)
        focus.clearFocus()
    }
    fun message(text: String) {
        snackbar.currentSnackbarData?.dismiss()
        scope.launch { snackbar.showSnackbar(text) }
    }
    fun change(targets: List<Note>, feedback: String, apply: (Note) -> Note, undo: (Note, Note) -> Note) {
        scope.launch {
            try {
                val originals = withContext(Dispatchers.IO) {
                    app.store.change(targets.map { it.id }, apply).associateBy { it.id }
                }
                selected = null
                marked = arrayListOf()
                if (originals.isEmpty()) return@launch
                view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                app.sync()
                snackbar.currentSnackbarData?.dismiss()
                val result = snackbar.showSnackbar(feedback, "Undo", duration = SnackbarDuration.Short)
                if (result == SnackbarResult.ActionPerformed) {
                    withContext(Dispatchers.IO) {
                        app.store.change(originals.keys) { undo(it, originals.getValue(it.id)) }
                    }
                    app.sync()
                }
            } catch (_: Exception) { message("Couldn’t save changes") }
        }
    }
    fun change(targets: List<Note>, action: NoteAction) =
        change(targets, action.message, action::apply, action::undo)
    tagging?.let { targets ->
        BulkTags(targets, options, { tagging = null }) { edits ->
            tagging = null
            change(targets, "Tags updated", edits::apply, edits::undo)
        }
    }
    fun toggle(note: Note, offset: Int) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    app.store.change(listOf(note.id)) { current ->
                        check(current.body == note.body)
                        current.toggleTask(offset)
                    }
                }
                view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                app.sync()
            } catch (_: Exception) { message("Couldn’t update task") }
        }
    }
    if (tagDialog) TagPicker(options, chosen, false, { tagDialog = false }) {
        if (it.isNotEmpty() && chosen.isEmpty() && filter == Filter.Inbox) filter = Filter.All
        chosen = ArrayList(it)
        tagDialog = false
    }
    if (draftDialog) AlertDialog(onDismissRequest = { draftDialog = false }, title = { Text("Drafts") }, text = {
        LazyColumn {
            items(app.drafts.all.entries.toList()) { (id, value) ->
                val draft = JSONObject(value.toString())
                val label = draft.optString("title").ifBlank { draft.optString("body").ifBlank { "Image draft" } }
                Text(label, Modifier.fillMaxWidth().clickable {
                    draftDialog = false
                    context.startActivity(Intent(context, EditActivity::class.java).putExtra("draft", id))
                }.padding(vertical = 14.dp), maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }, confirmButton = { TextButton(onClick = { draftDialog = false }) { Text("Close") } })
    if (showUpdates) UpdateDialog(app, update) { showUpdates = false }
    if (pairing) PairDialog(app) { pairing = false }
    BackHandler(selection.isNotEmpty()) { marked = arrayListOf() }
    BackHandler(selected != null) { selected = null }
    BackHandler(drawer.isOpen) { scope.launch { drawer.close() } }
    val current = all.find { it.id == selected }
    LaunchedEffect(data, selected) {
        if (data != null && current == null) selected = null
    }
    ModalNavigationDrawer(drawerState = drawer, gesturesEnabled = drawer.isOpen, drawerContent = {
        LibraryDrawer(app, filter, chosen, catalog, draftCount, pending, status,
            select = { afterDrawer { navigate(it) } }, tag = { afterDrawer { showTag(it) } },
            tags = { afterDrawer { tagDialog = true } }, drafts = { afterDrawer { draftDialog = true } },
            readyVersion = update.release?.version?.takeIf { update.phase == UpdatePhase.Ready },
            updates = { afterDrawer { showUpdates = true } },
            settings = { afterDrawer { pairing = true } })
    }) {
        SharedTransitionLayout {
            AnimatedContent(targetState = current?.id, label = "Open note",
                transitionSpec = { fadeIn() togetherWith fadeOut() }) { id ->
                @Composable fun bounds(key: String) = Modifier.sharedBounds(rememberSharedContentState(key),
                    animatedVisibilityScope = this@AnimatedContent,
                    resizeMode = SharedTransitionScope.ResizeMode.ScaleToBounds())
                if (id != null) {
                    val note = all.find { it.id == id }
                    if (note != null) Box(bounds(id)) {
                        Reader(app, note, options, ::showTag, { selected = null }) { change(listOf(note), it) }
                    }
                } else Scaffold(snackbarHost = { SnackbarHost(snackbar) }, bottomBar = {
                    if (selection.isNotEmpty()) SelectionBar(selection, { marked = arrayListOf() }, { tagging = selection }) {
                        change(selection, it)
                    }
                }, floatingActionButton = {
                    if (selection.isEmpty()) ExtendedFloatingActionButton(
                        text = { Text(if (filter == Filter.Tasks) "New TODO" else "New note") },
                        icon = { Icon(Icons.Default.Add, if (hideSearch) "New note" else null) }, expanded = !hideSearch,
                        containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary,
                        onClick = {
                            val tags = if (filter == Filter.Tasks && chosen.none { it.equals("TODO", true) }) chosen + "TODO" else chosen
                            context.startActivity(Intent(context, EditActivity::class.java)
                                .putStringArrayListExtra("tags", ArrayList(tags)))
                        })
                }) { padding ->
                    var focused by remember { mutableStateOf(false) }
                    val connection = remember(filter, query, chosen) {
                        object : NestedScrollConnection {
                            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                                if (source == NestedScrollSource.UserInput && consumed.y != 0f) {
                                    hideSearch = consumed.y < 0f
                                    if (focused) focus.clearFocus()
                                }
                                return Offset.Zero
                            }
                        }
                    }
                    val nearTop by remember(scroll) { derivedStateOf {
                        scroll.firstVisibleItemIndex == 0 && scroll.firstVisibleItemScrollOffset == 0
                    } }
                    Box(Modifier.padding(padding).fillMaxSize()) {
                        if (data == null) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 76.dp))
                        else if (visible.isEmpty()) {
                            Column(Modifier.fillMaxWidth().padding(top = 136.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(if (query.isNotBlank() || chosen.isNotEmpty()) "No matching notes" else "No notes here yet",
                                    style = MaterialTheme.typography.titleMedium)
                                if (!app.connection().valid) TextButton(onClick = { pairing = true }) { Text("Connect to Keeper") }
                            }
                        } else LazyColumn(Modifier.fillMaxSize().nestedScroll(connection), state = scroll,
                            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 76.dp, bottom = 96.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            val results = visible
                            itemsIndexed(results, key = { _, note -> note.id }) { index, note ->
                                val previous = results.getOrNull(index - 1)
                                if (previous != null && (if (filter == Filter.Duplicates) previous.body != note.body
                                    else !note.pinned && previous.pinned)) {
                                    HorizontalDivider(Modifier.padding(start = 8.dp, end = 8.dp, top = 3.dp, bottom = 11.dp))
                                }
                                NoteCard(app, note, bounds(note.id), note.id in marked, selection.isNotEmpty(),
                                    select = { select(note) }, toggle = { toggle(note, it) },
                                    complete = { change(listOf(note), if (note.archived) NoteAction.Unarchive else NoteAction.Archive) }) {
                                    focus.clearFocus()
                                    selected = note.id
                                }
                            }
                        }
                        androidx.compose.animation.AnimatedVisibility(!hideSearch || nearTop || visible.isEmpty(),
                            enter = slideInVertically { -it }, exit = slideOutVertically { -it }) {
                            Box(Modifier.onFocusChanged { focused = it.hasFocus }) {
                                LibraryBar(query, { query = it }, filter, chosen, attention, open = {
                                    focus.clearFocus()
                                    scope.launch { drawer.open() }
                                }, clear = { navigate(Filter.Inbox) })
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SelectionBar(notes: List<Note>, close: () -> Unit, tags: () -> Unit, act: (NoteAction) -> Unit) {
    BottomAppBar {
        Tool(Icons.Default.Close, "Clear selection", onClick = close)
        Text(notes.size.toString(), style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.weight(1f))
        if (notes.none { it.trashed }) {
            Tool(ImageVector.vectorResource(R.drawable.ic_label), "Edit tags", onClick = tags)
            val unpin = notes.all { it.pinned }
            Tool(pinIcon(unpin), if (unpin) "Unpin" else "Pin") {
                act(if (unpin) NoteAction.Unpin else NoteAction.Pin)
            }
            val unarchive = notes.all { it.archived }
            Tool(ImageVector.vectorResource(if (unarchive) R.drawable.ic_unarchive else R.drawable.ic_archive),
                if (unarchive) "Unarchive" else "Archive") {
                act(if (unarchive) NoteAction.Unarchive else NoteAction.Archive)
            }
            Tool(Icons.Default.Delete, "Move to trash") { act(NoteAction.Trash) }
        } else Tool(ImageVector.vectorResource(R.drawable.ic_restore), "Restore") { act(NoteAction.Restore) }
    }
}
