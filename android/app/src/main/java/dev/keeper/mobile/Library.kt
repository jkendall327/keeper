package dev.keeper.mobile

import android.content.Intent
import android.view.HapticFeedbackConstants
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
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

private data class LibraryData(val notes: List<Note>, val catalog: Map<String, String>) {
    val search = LibrarySearch(notes)
}

private data class Results(val data: LibraryData, val filters: Filters, val query: String,
                           val groups: Map<Section, List<Note>>)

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
    var filters by rememberSaveable { mutableStateOf(Filters()) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var filterDialog by rememberSaveable { mutableStateOf(false) }
    var draftDialog by rememberSaveable { mutableStateOf(false) }
    var marked by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    val all = data?.notes.orEmpty()
    val catalog = data?.catalog.orEmpty()
    val options = remember(catalog) { catalog.keys.toList() }
    val pending = remember(all) { all.count { it.pending } }
    val attention = update.phase == UpdatePhase.Ready || remember(all) { all.any { it.issue != null } } ||
        status?.needsAttention == true || !app.connection().valid
    // Read the results as state inside the animated list, so it never holds
    // a previous snapshot while the search field is being updated.
    var created by rememberSaveable { mutableStateOf<String?>(null) }
    val compose = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        created = it.data?.getStringExtra("created")
    }
    var tagging by remember { mutableStateOf<List<Note>?>(null) }
    val result by produceState<Results?>(null, data, filters, query) {
        val source = data ?: return@produceState
        val conditions = filters
        val text = query
        value = withContext(Dispatchers.Default) {
            Results(source, conditions, text, source.search.results(conditions, text))
        }
    }
    val ready by remember { derivedStateOf {
        result?.takeIf { it.filters == filters && it.query == query }
    } }
    var shuffle by remember { mutableStateOf<Shuffle>(emptyMap()) }
    var collapsed by rememberSaveable { mutableStateOf(false) }
    val groups by remember { derivedStateOf {
        ready?.groups.orEmpty().mapValues { (section, notes) ->
            if (section == Section.Sight && collapsed) emptyList() else notes.orderedBy(shuffle[section])
        }
    } }
    val visible by remember { derivedStateOf { groups.values.flatten() } }
    val markedIds by remember { derivedStateOf { marked.toHashSet() } }
    val selection by remember {
        derivedStateOf {
            val ids = markedIds
            if (ids.isEmpty()) emptyList() else visible.filter { it.id in ids && it.issue == null }
        }
    }
    val scroll = key(filters, query) { rememberLazyListState() }
    val density = LocalDensity.current
    // These outlive the reader and filter changes. The list's top padding must not
    // fall back to an estimate while the bar is hidden, or the notes jump.
    val bar = remember(density) { BarScroll(with(density) { 40.dp.toPx() }) }
    var barHeight by remember { mutableStateOf(72.dp) }
    val showBar by remember(scroll, bar, density) { derivedStateOf {
        !bar.hidden || visible.isEmpty() || scroll.firstVisibleItemIndex == 0 &&
            scroll.firstVisibleItemScrollOffset < with(density) { barHeight.toPx() }
    } }
    fun search(next: Filters, text: String = query) {
        marked = arrayListOf()
        shuffle = emptyMap()
        filters = next
        query = text
        bar.show()
    }
    fun navigate(next: Filters, text: String = query) {
        focus.clearFocus()
        selected = null
        search(next, text)
    }
    fun openFilters() {
        focus.clearFocus()
        filterDialog = true
    }
    fun afterDrawer(action: () -> Unit) {
        scope.launch { drawer.close() }
        action()
    }
    fun showTag(tag: String) = navigate(Filters(tags = setOf(tag)))
    fun select(note: Note) {
        if (note.issue != null) return
        if (selection.any { it.trashed != note.trashed }) return
        bar.show()
        marked = ArrayList(if (note.id in markedIds) marked - note.id else marked + note.id)
        focus.clearFocus()
    }
    fun message(text: String) {
        snackbar.currentSnackbarData?.dismiss()
        scope.launch { snackbar.showSnackbar(text) }
    }
    fun change(targets: List<Note>, feedback: String, apply: (Note) -> Note, undo: (Note, Note) -> Note,
               keepSelection: Boolean = false) {
        scope.launch {
            try {
                val originals = withContext(Dispatchers.IO) {
                    app.store.change(targets.map { it.id }, apply).associateBy { it.id }
                }
                selected = null
                if (!keepSelection) marked = arrayListOf()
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
            change(targets, "Tags updated", edits::apply, edits::undo, keepSelection = true)
        }
    }
    fun toggle(note: Note, offset: Int) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    app.store.change(listOf(note.id)) { current ->
                        // Another box may have changed since this card was drawn.
                        check(current.body.uncheckedTasks() == note.body.uncheckedTasks())
                        current.toggleTask(offset)
                    }
                }
                view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                app.sync()
            } catch (_: Exception) { message("Couldn’t update task") }
        }
    }
    if (filterDialog) SearchFilters(options, filters, ready?.let { visible.size },
        { search(it) }, { filterDialog = false })
    if (draftDialog) AlertDialog(onDismissRequest = { draftDialog = false }, title = { Text("Drafts") }, text = {
        LazyColumn {
            items(app.drafts.all.entries.toList()) { (id, value) ->
                val draft = JSONObject(value.toString())
                val label = draft.optString("title").ifBlank { draft.optString("body").ifBlank { "Image draft" } }
                Text(label, Modifier.fillMaxWidth().clickable {
                    draftDialog = false
                    compose.launch(Intent(context, EditActivity::class.java).putExtra("draft", id))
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
    // A new note joins the top of the list. Say so when that is out of view, without moving the reader.
    LaunchedEffect(created, data, result) {
        val id = created ?: return@LaunchedEffect
        val shown = data ?: return@LaunchedEffect
        if (ready?.data !== shown || shown.notes.none { it.id == id }) return@LaunchedEffect
        // Wait for the list to lay out the new results.
        repeat(2) { withFrameNanos {} }
        created = null
        if (scroll.layoutInfo.visibleItemsInfo.any { it.key == id }) return@LaunchedEffect
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            if (snackbar.showSnackbar("Saved", "View", duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed) {
                focus.clearFocus()
                selected = id
            }
        }
    }
    ModalNavigationDrawer(drawerState = drawer, gesturesEnabled = drawer.isOpen, drawerContent = {
        LibraryDrawer(app, filters.drawerView, filters.tags, catalog, draftCount, pending, status?.text,
            select = { afterDrawer { navigate(Filters.from(it)) } }, tag = { afterDrawer { showTag(it) } },
            tags = { afterDrawer(::openFilters) }, drafts = { afterDrawer { draftDialog = true } },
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
                    val label = if (filters.view == Filter.Tasks) "New TODO" else "New note"
                    // Material hides the text from screen readers, so the icon always carries the label.
                    if (selection.isEmpty()) ExtendedFloatingActionButton(
                        text = { Text(label) }, icon = { Icon(Icons.Default.Add, label) }, expanded = showBar,
                        containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary,
                        onClick = {
                            val chosen = filters.tags
                            val tags = if (filters.view == Filter.Tasks && chosen.none { it.equals("TODO", true) }) chosen + "TODO" else chosen
                            compose.launch(Intent(context, EditActivity::class.java)
                                .putStringArrayListExtra("tags", ArrayList(tags)))
                        })
                }) { padding ->
                    var focused by remember { mutableStateOf(false) }
                    val connection = remember(bar) {
                        object : NestedScrollConnection {
                            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                                if (source == NestedScrollSource.UserInput && consumed.y != 0f) {
                                    bar.drag(consumed.y)
                                    if (focused) focus.clearFocus()
                                }
                                return Offset.Zero
                            }
                        }
                    }
                    // The list anchors to its first note. At the very top, show new arrivals instead.
                    DisposableEffect(scroll, visible.firstOrNull()?.id) {
                        if (!scroll.isScrollInProgress && scroll.firstVisibleItemIndex == 0 &&
                            scroll.firstVisibleItemScrollOffset == 0) scroll.requestScrollToItem(0)
                        onDispose {}
                    }
                    Box(Modifier.padding(padding).fillMaxSize()) {
                        if (ready == null) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = barHeight))
                        else if (visible.isEmpty() && Section.Sight !in groups) {
                            Column(Modifier.fillMaxWidth().padding(top = barHeight + 60.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(if (query.isNotBlank() || filters.active) "No matching notes" else "No notes here yet",
                                    style = MaterialTheme.typography.titleMedium)
                                if (!app.connection().valid) TextButton(onClick = { pairing = true }) { Text("Connect to Keeper") }
                            }
                        } else LazyColumn(Modifier.fillMaxSize().nestedScroll(connection), state = scroll,
                            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = barHeight + 4.dp, bottom = 96.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            groups.entries.forEachIndexed { groupIndex, (section, results) ->
                                if (section == Section.Sight) item(key = "sight-header") {
                                    TextButton(onClick = { collapsed = !collapsed; marked = arrayListOf() }) {
                                        Icon(if (collapsed) Icons.Default.KeyboardArrowDown else Icons.Default.KeyboardArrowUp, null)
                                        Text("In sight")
                                    }
                                }
                                itemsIndexed(results, key = { _, note -> note.id }) { index, note ->
                                    if ((index == 0 && groupIndex > 0 && section != Section.Sight) ||
                                        (index > 0 && filters.duplicates && shuffle.isEmpty() && results[index - 1].body != note.body)) {
                                        HorizontalDivider(Modifier.padding(start = 8.dp, end = 8.dp, top = 3.dp, bottom = 11.dp))
                                    }
                                    NoteCard(app, note, bounds(note.id), note.id in markedIds, selection.isNotEmpty(),
                                        select = { select(note) }, toggle = { toggle(note, it) },
                                        complete = { change(listOf(note), if (note.archived) NoteAction.Unarchive else NoteAction.Archive) }) {
                                        focus.clearFocus()
                                        selected = note.id
                                    }
                                }
                            }
                        }
                        androidx.compose.animation.AnimatedVisibility(showBar,
                            enter = slideInVertically { -it }, exit = slideOutVertically { -it }) {
                            Box(Modifier.onFocusChanged { focused = it.hasFocus }.onSizeChanged {
                                barHeight = with(density) { it.height.toDp() }
                            }) {
                                LibraryBar(query, { search(filters, it) }, filters, { search(it) }, attention, open = {
                                    focus.clearFocus()
                                    scope.launch { drawer.open() }
                                }, clear = { navigate(Filters(), "") }, edit = ::openFilters,
                                    count = ready?.let { visible.size }, canShuffle = groups.values.any { it.size > 1 }, shuffle = {
                                        focus.clearFocus()
                                        shuffle = shuffledOrder(groups)
                                        scope.launch { scroll.scrollToItem(0) }
                                    }, selectAll = if (selection.isEmpty()) null else ({
                                        selection.firstOrNull()?.let { marked = visible.selectableIds(it.trashed) }
                                    }))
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
