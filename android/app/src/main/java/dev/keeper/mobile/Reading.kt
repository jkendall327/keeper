package dev.keeper.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import org.commonmark.node.*
import org.commonmark.node.Text as Literal
import org.commonmark.parser.IncludeSourceSpans
import org.commonmark.parser.Parser
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import androidx.lifecycle.compose.collectAsStateWithLifecycle

private val markdown = Parser.builder().includeSourceSpans(IncludeSourceSpans.BLOCKS).build()
private val webUrl = Regex("""https?://[^\s<>]+""")
private val task = Regex("""^(?:[-+*]|\d+[.)])\s+\[([ xX])]\s+""")

// Use source positions rather than substituting the first matching text. Repeated
// labels and checkboxes inside fenced examples must not change the wrong line.
internal data class PreviewTask(val start: Int, val end: Int, val offset: Int)

internal fun renderNote(source: String, primary: Color, tasks: MutableList<PreviewTask>? = null,
                        toggle: ((Int) -> Unit)?): AnnotatedString {
    val root = markdown.parse(source)
    val linkStyle = TextLinkStyles(SpanStyle(color = primary))
    return buildAnnotatedString {
        fun visit(node: Node, depth: Int, skip: Int = 0, number: Int = 1) {
            if (depth > 100) return
            var prefix = 0
            var taskOffset: Int? = null
            val before = length
            when (node) {
                is Literal -> {
                    val text = node.literal.drop(skip)
                    append(text)
                    if (tasks == null && node.parent !is Link) webUrl.findAll(text).forEach {
                        val url = it.value.trimEnd(')', '.', ',', ']', ';')
                        addLink(LinkAnnotation.Url(url, linkStyle), before + it.range.first, before + it.range.first + url.length)
                    }
                }
                is Code -> append(node.literal)
                is FencedCodeBlock -> append(node.literal.trimEnd())
                is IndentedCodeBlock -> append(node.literal.trimEnd())
                is SoftLineBreak, is HardLineBreak -> append("\n")
                is HtmlInline -> append(node.literal)
                is HtmlBlock -> append(node.literal)
                is ThematicBreak -> append("──────────")
                is BlockQuote -> append("│ ")
                is ListItem -> {
                    val span = node.sourceSpans.firstOrNull()
                    val offset = span?.inputIndex ?: -1
                    val marker = if (span != null && offset >= 0)
                        task.find(source.substring(offset, offset + span.length)) else null
                    val index = marker?.groups?.get(1)
                    when {
                        index != null -> {
                            val position = offset + index.range.first
                            if (tasks != null && node.parent?.parent is Document) taskOffset = position
                            append(if (index.value == " ") "☐  " else "☑  ")
                            if (toggle != null) addLink(LinkAnnotation.Clickable("task-$position", linkStyle) {
                                toggle(position)
                            }, before, length)
                            prefix = 4
                        }
                        node.parent is OrderedList -> append("$number. ")
                        else -> append("•  ")
                    }
                }
            }
            var ordinal = (node as? OrderedList)?.markerStartNumber ?: 1
            var child = node.firstChild
            while (child != null) {
                if (child is Block && (child.previous != null || child is ListBlock && node is ListItem))
                    append(if (child is ListItem || node is ListItem) "\n" else "\n\n")
                visit(child, depth + 1, if (child.previous == null) maxOf(prefix, skip) else 0, ordinal++)
                child = child.next
            }
            taskOffset?.let { tasks?.add(PreviewTask(before, length, it)) }
            if (length > before) when (node) {
                is StrongEmphasis -> addStyle(SpanStyle(fontWeight = FontWeight.Bold), before, length)
                is Emphasis -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), before, length)
                is Heading -> addStyle(SpanStyle(fontWeight = FontWeight.Bold, fontSize = if (tasks == null) (26 - node.level).sp else 17.sp), before, length)
                is Code, is FencedCodeBlock, is IndentedCodeBlock ->
                    addStyle(SpanStyle(fontFamily = FontFamily.Monospace), before, length)
                is Link -> if (tasks != null) addStyle(SpanStyle(color = primary), before, length)
                    else if (node.destination.startsWith("https://") || node.destination.startsWith("http://"))
                    addLink(LinkAnnotation.Url(node.destination, linkStyle), before, length)
            }
        }
        visit(root, 0)
    }
}

internal data class PreviewLine(val text: AnnotatedString, val offset: Int? = null)

// The card never needs an unbounded parse. Keep source offsets intact, including
// whitespace left in place of an image, and never turn fenced examples into tasks.
internal fun previewLines(body: String, primary: Color): List<PreviewLine> {
    val tasks = mutableListOf<PreviewTask>()
    val source = body.take(4096)
    val text = renderNote(source, primary, tasks, null)
    return buildList {
        fun paragraph(start: Int, end: Int) {
            val segment = text.subSequence(start, end)
            val first = segment.indexOfFirst { !it.isWhitespace() }
            if (first >= 0) add(PreviewLine(segment.subSequence(first, segment.indexOfLast { !it.isWhitespace() } + 1)))
        }
        var pos = 0
        for (task in tasks) {
            paragraph(pos, task.start)
            add(PreviewLine(text.subSequence(task.start + 3, task.end), task.offset))
            pos = task.end
        }
        paragraph(pos, text.length)
    }
}

@Composable
fun MarkdownPreview(body: String, editable: Boolean, toggle: (Int) -> Unit) {
    val primary = MaterialTheme.colorScheme.primary
    val lines = remember(body, primary) { previewLines(body, primary) }
    // Freeze which tasks are collapsed until the labels change or this card
    // leaves the screen. A tap must not move the next checkbox under the finger.
    val hidden = remember(lines) {
        val done = lines.filter { it.offset != null && body[it.offset] != ' ' }
        if (lines.size > 4 && done.size < lines.size) done.toSet() else emptySet()
    }
    val shown = lines.filter { it !in hidden || it.offset != null && body[it.offset] == ' ' }
    Column {
        shown.take(4).forEach { line ->
            val offset = line.offset
            if (offset == null) {
                Text(line.text, maxLines = if (shown.size == 1) 4 else 2,
                    style = MaterialTheme.typography.bodyLarge, overflow = TextOverflow.Ellipsis)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val done = body[offset] != ' '
                    if (editable) {
                        Checkbox(done, onCheckedChange = { toggle(offset) },
                            modifier = Modifier.semantics { contentDescription = line.text.text })
                    } else Checkbox(done, null, Modifier.size(48.dp))
                    Text(line.text, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        color = if (done) MaterialTheme.colorScheme.onSurfaceVariant else LocalContentColor.current,
                        textDecoration = if (done) androidx.compose.ui.text.style.TextDecoration.LineThrough else null)
                }
            }
        }
        val summary = buildList {
            if (shown.size > 4) add("+ ${shown.size - 4} more")
            val completed = hidden.count { it.offset != null && body[it.offset] != ' ' }
            if (completed > 0) add("$completed completed")
        }
        if (summary.isNotEmpty()) Text(summary.joinToString(" · "), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun MarkdownBody(note: Note, body: String, editable: Boolean, save: (Note) -> Unit) {
    val primary = MaterialTheme.colorScheme.primary
    val onToggle by rememberUpdatedState<(Int) -> Unit> { index ->
        save(note.toggleTask(index))
    }
    val rendered = remember(body, primary, editable) {
        renderNote(body, primary, toggle = if (editable) ({ index -> onToggle(index) }) else null)
    }
    Text(rendered, fontSize = 18.sp, lineHeight = 27.sp)
}

@Composable
fun NotePicture(app: KeeperApp, image: NoteImage, modifier: Modifier = Modifier,
                thumbnail: Boolean = false, zoomable: Boolean = false) {
    val file = (image as? NoteImage.Local)?.file
    val key = file?.name ?: (image as NoteImage.Reddit).url
    val model = file ?: key
    val available = if (file == null) true else {
        val present = remember(file) { app.store.mediaChanges.map { file.exists() }.distinctUntilChanged() }
        present.collectAsStateWithLifecycle(initialValue = remember(file) { file.exists() }).value
    }
    var ratio by remember(key, available) { mutableStateOf(app.store.aspect(key)) }
    var open by remember(model) { mutableStateOf(false) }
    var failed by remember(model, available) { mutableStateOf(false) }
    val size = if (thumbnail) modifier else modifier.fillMaxWidth().aspectRatio(ratio ?: (4f / 3f))
    Box(size.background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center) {
        if (!available || failed) {
            if (!thumbnail) Text(if (failed) "Image unavailable" else "Image waiting to download", Modifier.padding(12.dp))
        } else {
            AsyncImage(model, if (zoomable) "Open attachment" else "Attachment",
                Modifier.matchParentSize().then(if (zoomable) Modifier.clickable { open = true } else Modifier),
                contentScale = if (thumbnail) ContentScale.Crop else ContentScale.Fit,
                onSuccess = { result ->
                    val drawable = result.result.drawable
                    if (ratio == null) ratio = app.store.rememberSize(key, drawable.intrinsicWidth, drawable.intrinsicHeight)
                }, onError = { failed = true })
        }
    }
    if (open) Dialog(onDismissRequest = { open = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var zoom by remember { mutableFloatStateOf(1f) }
        var offset by remember { mutableStateOf(Offset.Zero) }
        val transform = rememberTransformableState { factor, pan, _ ->
            zoom = (zoom * factor).coerceIn(1f, 6f)
            offset = if (zoom <= 1f) Offset.Zero else offset + pan
        }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            AsyncImage(model, "Attachment", Modifier.fillMaxSize().graphicsLayer {
                scaleX = zoom; scaleY = zoom
                translationX = offset.x; translationY = offset.y
            }.transformable(transform))
            IconButton(onClick = { open = false }, modifier = Modifier.align(Alignment.TopEnd).statusBarsPadding()) {
                Icon(Icons.Default.Close, "Close image", tint = Color.White)
            }
        }
    }
}
