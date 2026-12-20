package dev.keeper.mobile

import android.content.Intent
import android.net.Uri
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

class CaptureActivity : ComponentActivity() {
    private val app get() = application as KeeperApp
    private var busy by mutableStateOf(false)
    private var failure by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val draft = sharedDraft(intent)
        setContent { KeeperTheme { ComposeNote(draft) } }
    }

    private fun save(draft: Draft, todo: Boolean, pinned: Boolean) {
        if (busy) return
        busy = true
        failure = null
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    app.store.capture(draft.body, draft.title, todo, pinned, draft.images)
                    app.sync()
                }
                Toast.makeText(this@CaptureActivity, "Saved on phone", Toast.LENGTH_SHORT).show()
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
        var body by rememberSaveable { mutableStateOf(draft.body) }
        var title by rememberSaveable { mutableStateOf(draft.title) }
        var todo by rememberSaveable { mutableStateOf(intent.getBooleanExtra("todo", false)) }
        var pinned by rememberSaveable { mutableStateOf(false) }
        var images by rememberSaveable { mutableStateOf(ArrayList(draft.images)) }
        val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(12)) {
            images = ArrayList((images + it).distinct())
        }
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            if (draft.body.isEmpty() && draft.images.isEmpty()) focus.requestFocus()
        }
        val enabled = !busy && (body.isNotBlank() || images.isNotEmpty())
        var discard by remember { mutableStateOf(false) }
        val exit = {
            if (!busy) {
                if (body != draft.body || title != draft.title || images != draft.images) discard = true
                else finish()
            }
        }
        BackHandler { exit() }
        Scaffold(Modifier.imePadding()) { padding ->
            Column(Modifier.padding(padding).padding(horizontal = 18.dp)) {
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = exit, enabled = !busy) { Icon(Icons.Default.Close, "Cancel") }
                    Text("New note", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    Button(enabled = enabled, onClick = { save(Draft(title, body, images), todo, pinned) }) {
                        Text(if (busy) "Saving…" else "Save")
                    }
                }
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth(), enabled = !busy,
                        placeholder = { Text("Title") }, singleLine = true, shape = RoundedCornerShape(16.dp))
                    OutlinedTextField(body, { body = it }, Modifier.fillMaxWidth().focusRequester(focus),
                        placeholder = { Text("Take a note…") }, enabled = !busy,
                        minLines = 5, maxLines = 14, shape = RoundedCornerShape(16.dp))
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
                    failure?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
                Row(Modifier.padding(vertical = 8.dp).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    FilterChip(todo, { todo = !todo }, label = { Text("TODO") }, enabled = !busy)
                    FilterChip(pinned, { pinned = !pinned }, label = { Text("Pinned") }, enabled = !busy)
                    AssistChip(onClick = {
                        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    }, label = { Text("Add images") }, enabled = !busy)
                }
            }
        }
        if (discard) AlertDialog(onDismissRequest = { discard = false }, title = { Text("Discard this draft?") },
            confirmButton = { TextButton(onClick = { finish() }) { Text("Discard") } },
            dismissButton = { TextButton(onClick = { discard = false }) { Text("Keep writing") } })
    }
}
