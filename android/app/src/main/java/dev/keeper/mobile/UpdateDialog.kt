package dev.keeper.mobile

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import androidx.compose.ui.platform.LocalContext

@Composable
internal fun UpdateDialog(app: KeeperApp, state: UpdateState, dismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val ready = state.release?.takeIf { state.phase == UpdatePhase.Ready }
    var requested by rememberSaveable { mutableStateOf<String?>(null) }
    var verifying by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun install(release: Release) {
        if (verifying) return
        verifying = true
        error = null
        scope.launch {
            try {
                val apk = withContext(Dispatchers.IO) { app.updates.forInstall(release) }
                val uri = FileProvider.getUriForFile(context, context.packageName + ".updates", apk)
                context.startActivity(Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            } catch (_: Exception) {
                error = "Couldn’t open this update. Check for updates again."
            } finally { verifying = false }
        }
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val approved = requested
        requested = null
        if (!context.packageManager.canRequestPackageInstalls()) {
            error = "Allow installs from Keeper to use the Android installer."
        } else if (ready != null && ready.sha256 == approved) install(ready)
    }

    AlertDialog(onDismissRequest = dismiss, title = { Text("Keeper updates") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Installed version ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.labelLarge)
            Text(when (state.phase) {
                UpdatePhase.Idle -> "Keeper checks for updates after syncing."
                UpdatePhase.Checking -> "Checking for updates…"
                UpdatePhase.Downloading -> "Downloading Keeper ${state.release?.version}…"
                UpdatePhase.Current -> "Keeper is up to date."
                UpdatePhase.Ready -> "Keeper ${ready?.version} is ready to install."
                UpdatePhase.Unavailable -> "No update information is available on this server."
                UpdatePhase.Failed -> "Couldn’t check or download the update. Try again when connected to Keeper."
            })
            if (ready != null && !context.packageManager.canRequestPackageInstalls()) {
                Text("Android will ask you to allow installs from Keeper before you can update.",
                    style = MaterialTheme.typography.bodySmall)
            }
            if (state.busy || verifying) LinearProgressIndicator(Modifier.fillMaxWidth())
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (ready != null) Button(enabled = !verifying, modifier = Modifier.fillMaxWidth(), onClick = {
                if (context.packageManager.canRequestPackageInstalls()) install(ready)
                else {
                    requested = ready.sha256
                    try {
                        permission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + context.packageName)))
                    } catch (_: Exception) {
                        requested = null
                        error = "Open Android settings to allow installs from Keeper."
                    }
                }
            }) { Text("Install update") }
            state.release?.history?.forEach { (version, description) ->
                HorizontalDivider()
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(version, style = MaterialTheme.typography.titleSmall)
                    Text(description, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }, confirmButton = { TextButton(onClick = dismiss) { Text("Close") } },
        dismissButton = {
            TextButton(enabled = !state.busy && !verifying && app.connection().valid, onClick = {
                error = null
                app.updates.schedule()
            }) { Text("Check for updates") }
        })
}
