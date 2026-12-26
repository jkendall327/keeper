package dev.keeper.mobile

import android.content.Intent
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.lifecycleScope
import coil.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class Draft(val title: String, val body: String, val images: List<Uri>)

fun sharedDraft(intent: Intent): Draft {
    if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE)
        return Draft("", "", emptyList())
    val clip = intent.clipData
    val body = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        ?: clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString().orEmpty()
    val title = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.takeUnless { it == body }.orEmpty()
    val images = buildList {
        if (intent.action == Intent.ACTION_SEND_MULTIPLE)
            addAll(IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty())
        else IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let { add(it) }
        if (isEmpty() && clip != null && intent.type?.startsWith("image/") == true)
            for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { add(it) }
    }.filter { it.scheme == "content" }.distinct()
    return Draft(title, body, images)
}

// Only this private entry point can reopen a local draft or edit an existing note.
class EditActivity : CaptureActivity()

open class CaptureActivity : ComponentActivity() {
    private lateinit var draftId: String
    private var base: Note? = null
    private var restored: JSONObject? = null
    private var finished = false
    private var options: List<String> = emptyList()
    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("draftId", draftId)
        super.onSaveInstanceState(outState)
    }
    private val app get() = application as KeeperApp
    private var busy by mutableStateOf(false)
    private var failure by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val privateEntry = this is EditActivity
        draftId = savedInstanceState?.getString("draftId") ?: (if (privateEntry) intent.getStringExtra("draft") else null)
            ?: UUID.randomUUID().toString()
        restored = app.drafts.getString(draftId, null)?.let { JSONObject(it) }
        val editId = if (privateEntry) intent.getStringExtra("edit") else null
        lifecycleScope.launch {
            val notes = withContext(Dispatchers.IO) {
                val notes = app.store.notes()
                options = (app.store.tagNames() + notes.flatMap { it.tags } + "TODO").distinct()
                notes
            }
            base = restored?.optJSONObject("base")?.let { Note.fromServer(it) } ?: notes.find { it.id == editId }
            if (editId != null && base == null) { finish(); return@launch }
            val draft = base?.let { Draft(it.title, it.body, emptyList()) } ?: sharedDraft(intent)
            setContent { KeeperTheme { ComposeNote(draft) } }
        }
    }

    private fun save(draft: Draft, tags: List<String>, pinned: Boolean) {
        if (busy) return
        busy = true
        failure = null
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val original = base
                    if (original == null) {
                        val note = app.store.capture(draft.body, draft.title, false, pinned, draft.images, tags)
                        setResult(RESULT_OK, Intent().putExtra("created", note.id))
                    } else {
                        require(draft.body.toByteArray().size + draft.title.toByteArray().size < 750_000)
                        app.store.edit(original, original.copy(title = draft.title, body = draft.body, tags = tags, pinned = pinned))
                    }
                }
                finished = true
                app.drafts.edit().remove(draftId).apply()
                app.sync()
                if (this@CaptureActivity !is EditActivity) {
                    Toast.makeText(this@CaptureActivity, "Saved on phone", Toast.LENGTH_SHORT).show()
                }
                finish()
            } catch (e: Exception) {
                failure = if (e is IllegalArgumentException) "Check the note size and images. Use up to 12 images and 50 MB."
                    else "Couldn’t save on this phone. Check storage or reselect the images."
                busy = false
            }
        }
    }

    @Composable
    private fun ComposeNote(draft: Draft) {
        val initialTags = base?.tags ?: if (this is EditActivity)
            intent.getStringArrayListExtra("tags").orEmpty() else emptyList()
        var body by remember { mutableStateOf(restored?.optString("body") ?: draft.body) }
        var title by remember { mutableStateOf(restored?.optString("title") ?: draft.title) }
        var tags by remember { mutableStateOf(restored?.optJSONArray("tags")?.let(::strings) ?: initialTags) }
        val todo = tags.any { it.equals("TODO", true) }
        var tagDialog by rememberSaveable { mutableStateOf(false) }
        var pinned by remember { mutableStateOf(restored?.optBoolean("pinned") ?: base?.pinned ?: false) }
        var images by remember { mutableStateOf(restored?.optJSONArray("images")?.let { items ->
            ArrayList(strings(items).map(Uri::parse))
        } ?: ArrayList(draft.images)) }
        val dirty = body != draft.body || title != draft.title || images != draft.images ||
            tags != initialTags || pinned != (base?.pinned ?: false)
        // SharedPreferences applies in memory immediately and flushes on activity stop.
        LaunchedEffect(Unit) {
            snapshotFlow {
                JSONObject().put("body", body).put("title", title).put("tags", JSONArray(tags))
                    .put("pinned", pinned).put("images", JSONArray(images.map { it.toString() }))
                    .put("base", base?.json()).toString()
            }.collect { value ->
                if (!finished) {
                    if (body.isBlank() && title.isBlank() && images.isEmpty() && base == null)
                        app.drafts.edit().remove(draftId).apply()
                    else if (base == null || restored != null || body != draft.body || title != draft.title ||
                        tags != initialTags || pinned != base?.pinned)
                        app.drafts.edit().putString(draftId, value).apply()
                    else app.drafts.edit().remove(draftId).apply()
                }
            }
        }
        val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(12)) {
            images = ArrayList((images + it).distinct())
        }
        val enabled = !busy && (body.isNotBlank() || images.isNotEmpty() || base?.files?.isNotEmpty() == true)
        var discard by remember { mutableStateOf(false) }
        val cancel = {
            if (!busy) {
                if (dirty || restored != null || (base == null && (body.isNotBlank() || images.isNotEmpty()))) discard = true
                else finish()
            }
        }
        fun exit() {
            if (busy) return
            // Receiving an external share alone is not consent to save it.
            // Rotating restores its draft, which is not consent either.
            if (enabled && (dirty || (restored != null && this@CaptureActivity is EditActivity))) save(Draft(title, body, images), tags, pinned)
            else cancel()
        }
        BackHandler { exit() }
        // Let the scaffold paint behind the keyboard throughout its animation.
        Scaffold { padding ->
            Column(Modifier.padding(padding).consumeWindowInsets(padding).imePadding().padding(horizontal = 18.dp)) {
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Tool(Icons.AutoMirrored.Filled.ArrowBack, "Back", !busy) { exit() }
                    Text(if (base == null) "New note" else "Edit note", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    Tool(Icons.Default.Close, "Cancel", !busy, onClick = cancel)
                    Button(enabled = enabled, onClick = { save(Draft(title, body, images), tags, pinned) }) {
                        Text(if (busy) "Saving…" else "Save")
                    }
                }
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth(), enabled = !busy,
                        placeholder = { Text("Title") }, singleLine = true, shape = RoundedCornerShape(16.dp))
                    // Scaffold composes its content during layout. Request focus in the
                    // field's own composition so the requester is already attached.
                    val focus = remember { FocusRequester() }
                    OutlinedTextField(body, { body = it }, Modifier.fillMaxWidth().focusRequester(focus),
                        placeholder = { Text("Take a note…") }, enabled = !busy,
                        minLines = 5, maxLines = 14, shape = RoundedCornerShape(16.dp))
                    LaunchedEffect(focus) {
                        if (draft.body.isEmpty() && draft.images.isEmpty()) focus.requestFocus()
                    }
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        images.forEach { uri ->
                            Box {
                                AsyncImage(uri, "Selected image", Modifier.size(120.dp).clip(RoundedCornerShape(12.dp)),
                                    contentScale = ContentScale.Crop)
                                FilledIconButton(modifier = Modifier.align(Alignment.TopEnd), enabled = !busy,
                                    onClick = { images = ArrayList(images - uri) }) {
                                    Icon(Icons.Default.Close, "Remove image")
                                }
                            }
                        }
                    }
                    if (tags.isNotEmpty()) Text(tags.joinToString("  ·  "), color = MaterialTheme.colorScheme.primary)
                    if (restored != null && images.isNotEmpty()) Text("If an image is unavailable, remove it and select it again.")
                    failure?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
                Row(Modifier.padding(vertical = 8.dp).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    AssistChip(onClick = { tagDialog = true }, label = {
                        Text(if (tags.isEmpty()) "Tags" else "Tags (${tags.size})")
                    }, enabled = !busy)
                    FilterChip(todo, { tags = if (todo) tags.filterNot { it.equals("TODO", true) } else tags + "TODO" }, label = { Text("TODO") }, enabled = !busy)
                    FilterChip(pinned, { pinned = !pinned }, label = { Text("Pinned") }, enabled = !busy)
                    if (base == null) AssistChip(onClick = {
                        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }, label = { Text("Add images") }, enabled = !busy)
                }
            }
        }
        if (tagDialog) TagPicker(options, tags, { tagDialog = false }) {
            tags = it
            tagDialog = false
        }
        if (discard) AlertDialog(onDismissRequest = { discard = false }, title = { Text("Discard this draft?") },
            confirmButton = { TextButton(onClick = {
                finished = true
                app.drafts.edit().remove(draftId).apply()
                finish()
            }) { Text("Discard") } },
            dismissButton = { TextButton(onClick = { finish() }) { Text("Keep draft") } })
    }
}
