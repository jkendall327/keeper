# Keeper for Android

A native Android 8+ companion for one Keeper server. Capture, read, edit and organize notes offline. Install updates over the existing app to retain pairing, drafts and the upload queue. Save outstanding work and reload open desktop tabs when upgrading the server so the desktop editor uses revision checks.

## Install and use

1. Connect the phone to Tailscale. In Firefox, open `https://<keeper-host>.<tailnet>.ts.net/keeper.apk`. Install the signed package. If you temporarily allowed Firefox to install unknown apps, turn that permission back off.
2. Run `android/pair` from the project root in a private terminal on the server computer. In Keeper, tap **Connect to Keeper**. Check the HTTPS host and type the key. Spaces are optional. This is a reusable credential. Keep it private.
3. Wait for the first sync before relying on the offline copy. Open a note to read it. Searching from Inbox includes archived notes. Choose **Inbox** in the filter sheet to exclude them.
4. Long-press the Keeper launcher icon for **New note**. From Firefox or Photos, use **Share → Keeper**, review the draft and tap **Save**. Up to 12 images can be attached per note, with a combined limit of 50 MiB. Supported formats are JPEG, PNG, GIF, WebP, BMP and AVIF. Display support depends on the Android version.

Saved notes marked **On phone only** survive a restart. Don't uninstall or clear app data with pending notes. The app requests sync after saving, when opened, on manual refresh and roughly hourly as Android permits. The host must be awake, both user services running and the phone connected to the tailnet for sync. Background work can be delayed. After reconnecting, use **Menu → Sync now** for an immediate attempt.

If the menu shows **Can’t reach Keeper. Check Tailscale.**, make sure Tailscale is connected on the phone and the server computer is awake. Keeper retries automatically.

## Updating the phone

If you have a version before 0.5.0, install the latest `/keeper.apk` over your existing copy using Firefox once. Your pairing and notes stay in place. You can also use this route if the in-app updater is unavailable.

After a successful sync, Keeper checks the paired server for updates and quietly downloads newer builds, including over mobile data. Open **Menu → App updates** to check manually or read recent changes. A dot on the menu and an **Update to …** entry indicate that a download is ready.

Tap **Install update**. The first time, allow installs from Keeper in Android settings and return to Keeper. Confirm the update in the Android installer. You can disable the permission again afterward. Keeper verifies the file size, checksum, package name, version and signing certificate before offering an update and again before handing it to Android.

## Find and manage notes

Search titles and bodies offline. Words can appear in any order and the last word can be a prefix. The TODO list matches parts of words. Tap **Filters** beside the search field to combine text, tags and note properties. The result count updates as you choose.

- **Match all** requires every selected tag. **Match any** requires at least one. Try **2+ tags** or combine **Untagged** with **Has links** to find links to organize.
- Choose **Inbox**, **Archived** or **Trash** to narrow the location. **Duplicates** groups identical bodies across Inbox and Archive before applying other filters. In Trash it compares only trashed notes.
- Tap a filter chip to remove it. **Clear filters** keeps your text. Clearing the text keeps your filters. Drawer shortcuts such as **Links** replace filters and keep the text.
- **Shuffle notes** mixes the current results within each section. Changing the search, filters or view resets the order. Tap **In sight** in Inbox to collapse or expand those notes.
- Long-press a note, then tap **Select all** in the search bar to select visible results. Notes awaiting conflict review and collapsed notes are skipped. In **Unsynced**, trash and other notes are selected separately.

Long-press a note and select others, then tap the tag icon. A dash means only some notes have that tag. Leave it untouched to preserve those differences, tap once to add it to all or twice to remove it from all. **Done** saves locally and offers **Undo**.

- Open the menu in the search bar for **Inbox**, **TODO**, **Archive**, **In sight**, **Trash**, **All**, pinned notes and tags. Scroll up to bring search back. The × clears search, then returns to Inbox.
- Tap a tag for all matching notes, including archived ones. The icon next to **Tags** in the drawer also opens the filter sheet. New notes inherit the tags you are browsing.
- Tap a checkbox in the list to check a Markdown task. The separate checkbox for a TODO completes and archives the entire note. Open it in Archive to reopen it. Long-press a card to select multiple notes for pinning, archiving, trashing or restoring. Tap **Undo** to reverse a batch.
- Open a note and use the bottom toolbar to edit, change tags, pin, archive or trash. Long-press an icon for its label. Back saves valid edits and new notes on the phone. Use × to discard or keep a draft, then reopen it from **Menu → Drafts**. For unedited shares, tap **Save**. A shared image may require reselection if its source permission expires before saving.
- Image-only notes show complete images in the list. Tap a note, then an image, to zoom. Keeper stores image proportions for future views. The first display can resize as the file arrives. Managing existing attachments, changing In sight slots, reminders, global tag administration and permanent deletion still use desktop Keeper.
- Sync runs quietly. Open the drawer for sync status and **Unsynced** notes. A dot on the menu flags connection setup, access problems or notes that need review. Open a flagged note to compare copies. **Keep both** creates a new note, **Use mine** retries against the reviewed server copy and **Discard my changes** drops the phone edits. A deleted note can be saved as a new note. Both notes share existing images, which stay until neither note uses them.

## How sync works

The phone stores notes in app-private SQLite and copies shared images into private storage before reporting success. A pending row acts as the upload queue. The server accepts creates with a client-generated UUID. It atomically writes the note, attachment metadata and a receipt. An identical retry returns the same ID, including after a desktop deletion. Different content for that UUID returns HTTP 409 and remains on the phone.

Each saved edit is queued separately with its original state, proposed state and a stable operation ID. The server checks the affected fields and stores a receipt in the same SQLite transaction as the write. Independent title, body and tag changes can merge. Conflicting edits stay on the phone for review. The desktop editor retains the revision it opened, even across background refreshes, and can save a conflicting draft as a copy.

The version 2 snapshot includes the archive, trash, tag catalog, optional tag icons and In sight deadlines. Older clients continue to receive a snapshot without trash. The phone replaces the synced rows in one transaction, preserving pending writes made during the request. Unchanged snapshots use ETags. Referenced images are cached separately and require a completed download to work offline. A server-side deletion disappears from the phone on the next successful refresh. This cache is not a backup.

Local images and animated GIFs use the private offline cache. When displayed, direct HTTPS image links on `i.redd.it` and `preview.redd.it` (including Markdown images) load from Reddit through a separate client without Keeper credentials or redirects. This exposes the requested URL and the device's network address to Reddit. Linked images may require connectivity. A static preview or video link cannot supply animated GIF frames.

The app stores the pairing key in private preferences. Android backup is disabled and no external analytics or hosted sync service is used. The phone's lock and Android app isolation protect this local copy. Shared links use Keeper's existing desktop link preview behavior.

## Server setup

The mobile listener is optional. Configure the following environment variables on the existing Keeper service and restart it.

- `KEEPER_MOBILE_KEY_FILE` enables the listener on `127.0.0.1:3002`. Point it at a private file containing a random base64url or hex token of 22–128 characters. The local pairing helper reads `~/.local/share/keeper-android/mobile.key`.
- `KEEPER_MOBILE_PEERS` is a comma-separated list of the phone's Tailscale IPv4 and IPv6 addresses without spaces. Set it before serving the installer. If omitted, every peer that can reach the listener can download the APK. All data routes always require the key.
- `KEEPER_MOBILE_APK_FILE` optionally serves the signed APK from `/keeper.apk`. The key is never included in the APK.

Use Tailscale Serve with HTTPS at the origin root, pointing only to port 3002. Keep the desktop service on localhost. The peer check trusts Serve to replace X-Forwarded-For and assumes a trusted local machine. Do not enable Funnel. Recheck the allowed IPs if the phone is removed and re-enrolled.

On this host the userspace daemon is `keeper-tailscale.service`, with configuration for Keeper in `~/.config/systemd/user/keeper.service.d/mobile.conf`. Inspect or stop the private HTTPS proxy with the local CLI.

```sh
ts="$HOME/.local/share/keeper-tailscale/tailscale"
socket="$XDG_RUNTIME_DIR/keeper-tailscale/tailscaled.sock"
"$ts" --socket="$socket" serve status
# To stop serving
"$ts" --socket="$socket" serve --https=443 off
# To resume
"$ts" --socket="$socket" serve --bg --https=443 http://127.0.0.1:3002
```

To revoke a lost phone, remove it from the tailnet, rotate the key file with a fresh random token, and restart Keeper. Revocation cannot erase the phone's existing offline copy.

## Build and update

A standard setup uses JDK 17 or 21, Android SDK platform 35 and build tools 35.0.0. From this directory run `./gradlew :app:assembleDebug :app:testDebugUnitTest`. Run `npm ci` at the repository root before the Android tests on a fresh checkout. The tests use SQLite under Robolectric. The end-to-end sync tests start a local Node process with Keeper's real mobile routes and a disposable database on a random loopback port. One of them loses requests and acknowledgements at random. A debug package has a different signature from a release package. Use an emulator for debug work.

On the configured host, from the repository root, use the checkout-local tools in the ignored `.scratch/android-tools` directory.

```sh
android/local-tools gradle :app:assembleDebug :app:testDebugUnitTest
KEEPER_ORIGIN=https://keeper.example.ts.net android/release
```

Before publishing a new build, increase `versionCode`, set `versionName` in `android/app/build.gradle` and prepend a short entry to `android/releases.json`. Replace the placeholder host with the HTTPS name before running the release command. The origin is optional for a generic build.

The helper signs and verifies the APK, then replaces `~/.local/share/keeper-android/keeper.apk` and `keeper.apk.json`. The paired endpoint `/api/mobile/update` reads the adjacent JSON file on demand. Each release becomes available immediately on the same private feed. No server restart is needed to publish subsequent APKs.

Future in-place updates require the same signing key. Keep an encrypted backup of `keeper.p12` and `signing.pass` from that directory. Store its recovery passphrase separately somewhere accessible if the build computer is lost. To restore a GPG-encrypted tar archive, use a private, empty directory and run `gpg --decrypt /path/to/Keeper-Android-signing.tar.gpg | tar -xf -`. Restore both files to the signing directory with owner-only permissions.
